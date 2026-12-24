import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { WebSocket } from "ws";
import { BridgeLink, LostError, type Attempt } from "../bridge-link.js";
import type { CallLimits } from "../limits.js";
import type { ToolService } from "../mcp.js";
import type { JsonRpcResponse } from "../protocol.js";
import { DroppedCalls, type AskedCall } from "./calls.js";
import { LinkedPeers, openedAt, type LinkedSocket } from "./links.js";
import { Playtest } from "./playtest.js";
import { routeFor } from "./routing.js";
import { Session } from "./session.js";

/** TART_CHAOS_FROM moves on to seeds no run has tried. */
const FIRST_SEED = Number(process.env.TART_CHAOS_FROM ?? 1);
const SEEDS = 500;
const TOOL_TIMEOUT_MS = 2_000;
const STEP_MS = 20;
/** Dispatch.luau defers each call, so a cancel right behind it is heard first. */
const DEFER_MS = 5;

const FORGOTTEN = "Studio no longer knows that call, so it may or may not have run";

/** What the playtest is called. */
const TEST = "0".repeat(36);

/** The same seed always gives the same run, so a failure can be replayed on its own. */
function random(seed: number): () => number {
	let state = seed;
	return () => {
		state = (state + 0x6d2b79f5) | 0;
		let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
		mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
		return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
	};
}

type Message = { id: string; method: string; params: { id: string; arguments: { word: string }; remainingMs: number; again?: true | "here"; player?: number } };
type Kept = { state: "running" | "finished" | "unkept"; word: string; cancelled: boolean };

/** What one DataModel's plugin keeps, as Dispatch.luau does, except that it forgets sooner: a call it remembers never runs again. */
class Memory {
	private readonly calls = new Map<string, Kept>();
	private readonly arrived: Record<string, number> = {};
	private readonly newestForgotten: Record<string, number> = {};
	/** The DataModel closed, and what ran in it with it. */
	gone = false;
	/** The number the window gave it, when it's a client. */
	player?: number;
	/** Send on whatever connection there is by then. */
	send?: (message: object) => void;

	constructor(
		readonly number: number,
		private readonly roll: () => number,
		private readonly events: { ran(word: string, by: Memory): void; ended(word: string, cancelled: boolean, by: Memory): void; forgot(word: string): void },
		/** The number Studio gave its player. */
		readonly studioPlayer: number,
	) {}

	receive({ id, method, params }: Message): void {
		if (method === "welcome") {
			assert.equal(params.player, this.player, "the bridge took a client for another");
			return;
		}
		if (method === "tool/cancel") {
			const call = this.calls.get(params.id);
			if (call?.state === "running") call.cancelled = true;
			else this.send?.({ method: "tool/ended", params: { id: params.id } });
			return;
		}
		const before = this.calls.get(id);
		if (before) {
			if (before.state === "finished") this.reply(id, before.word);
			else if (before.state === "unkept") this.reply(id, "too large to keep");
			return;
		}
		const [process, number] = id.split("-") as [string, string];
		const newest = params.again === "here" ? (this.newestForgotten[process] ?? 0) : (this.arrived[process] ?? Infinity);
		if (params.again && Number(number) <= newest) {
			this.reply(id, FORGOTTEN);
			return;
		}
		const { word } = params.arguments;
		const call: Kept = { state: "running", word, cancelled: false };
		this.calls.set(id, call);
		this.arrived[process] = Math.max(this.arrived[process] ?? 0, Number(number));
		const { remainingMs } = params;
		setTimeout(() => {
			if (call.cancelled || remainingMs <= DEFER_MS) this.finish(id, call, "it did not start");
			else this.run(id, call);
		}, DEFER_MS);
	}

	private run(id: string, call: Kept): void {
		if (this.gone) return;
		this.events.ran(call.word, this);
		setTimeout(() => {
			if (this.roll() < 0.5) this.send?.({ method: "tool/progress", params: { id, progress: 1 } });
		}, this.roll() * 1_500);
		setTimeout(() => {
			if (this.gone) return;
			this.events.ended(call.word, call.cancelled, this);
			this.finish(id, call, call.word);
		}, this.roll() * 3_000);
	}

	private finish(id: string, call: Kept, word: string): void {
		call.state = this.roll() < 0.1 ? "unkept" : "finished";
		call.word = word;
		this.reply(id, word);
		const finished = [...this.calls].filter(([, { state }]) => state !== "running");
		if (finished.length <= 2) return;
		const [oldest, { word: gone }] = finished[0]!;
		this.calls.delete(oldest);
		this.events.forgot(gone);
		const [process, number] = oldest.split("-") as [string, string];
		this.newestForgotten[process] = Math.max(this.newestForgotten[process] ?? 0, Number(number));
	}

	private reply(id: string, word: string): void {
		this.send?.({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: word }] } });
	}
}

/**
 * A Studio window running a playtest, and a session that shares its bridge, over the server's own BridgeLink, Session,
 * LinkedPeers and DroppedCalls. Each test DataModel has a socket of its own beside its link, unless Studio refuses it one,
 * and goes on over the link when that drops. Everything between two sides takes time and keeps its order, and whatever
 * is on the way when a connection drops is lost. The bridge can go too, with all it knew. A player can leave and another join.
 */
class Studio {
	readonly sessions = new Map<number, Session>();
	readonly link: BridgeLink;
	/** The time it takes to cross. */
	readonly delay: number;
	/** Since when each DataModel can be told anything, if it can. */
	readonly upSince = new Map<number, number>();
	bridgeDiedAt = -Infinity;
	private dropped = new DroppedCalls();
	private readonly memories = new Map<number, Memory>();
	private links?: LinkedPeers;
	private test!: Playtest;
	/** Every number the window has given a client. */
	private readonly used: number[] = [];
	private linked = 0;
	private relay = { readyState: 3 };
	/** The test DataModels' own sockets, and how long one takes to cross. */
	private readonly own = new Map<number, { readyState: number }>();
	private readonly answered = new Set<number>();
	private readonly offers = new Map<number, string>();
	private readonly ownDelay: number;
	private connection = 0;
	private onBridgeLost: () => void = () => {};
	private loseBridge: () => void = () => {};

	constructor(private readonly roll: () => number, private readonly events: ConstructorParameters<typeof Memory>[2]) {
		this.delay = roll() * 60;
		this.ownDelay = roll() * this.delay;
		// Linked last player first, as Studio may, so the order isn't their number.
		for (const number of [0, 1, 2]) this.memories.set(number, new Memory(number, roll, events, 3 - number));
		this.linked = 2;
		this.connect();
		this.link = new BridgeLink((attempt) => this.attach(attempt));
	}

	/** What the session sharing the bridge gets hold of: this one, until it dies. */
	private async attach({ again, onLost }: Attempt): Promise<ToolService> {
		if (again) await new Promise((resolve) => setTimeout(resolve, this.roll() * 1_500));
		const died = new Promise<never>((_resolve, reject) => {
			this.loseBridge = () => reject(new LostError("bridge lost, may or may not have run"));
		});
		let isDead = false;
		died.catch(() => (isDead = true));
		this.onBridgeLost = onLost;
		const call = async (name: string, args: Record<string, unknown>, limits: CallLimits, asked: AskedCall) => {
			const player = Number(name);
			const by = Date.now() + 15_000;
			// As callLocal does: a window that isn't there may be on its way back.
			for (;;) {
				const window = this.sessions.get(0);
				const context = player === 0 ? "plugin" : "client";
				const { target, problem } = window?.isOpen ? await routeFor(window, { context, player }, asked.again ? undefined : limits.signal) : {};
				if (isDead) return died;
				if (target) return target.call("echo", args, undefined, limits, { ...asked, here: player === 0 }) as Promise<CallToolResult>;
				if (problem || Date.now() > by) throw new Error(asked.again ? "Studio never came back, so it may or may not have run" : (problem ?? "no window, so it didn't run"));
				await new Promise((resolve) => setTimeout(resolve, 50));
				if (isDead) return died;
			}
		};
		return {
			list: () => [],
			call: (name, args, _onProgress, limits, asked) => Promise.race([call(name, args, limits!, asked!), died]),
			onChanged: () => {},
			offChanged: () => {},
		};
	}

	/** Runs `arrive` after the crossing, if this connection is still the one that's open. */
	private cross(arrive: () => void): void {
		const { connection } = this;
		setTimeout(() => {
			if (this.connection === connection) arrive();
		}, this.delay);
	}

	private connect(): void {
		const { connection } = this;
		const relay = {
			OPEN: 1,
			readyState: 1,
			close: () => {},
			send: (text: string) => {
				if (this.connection === connection) this.cross(() => this.toStudio(text));
			},
		};
		this.relay = relay;
		this.own.clear();
		const window = this.open(0, relay, "window");
		const test = window.tests.start(TEST);
		this.test = test;
		if (this.memories.size > 1) test.resume(this.used);
		const { dropped } = this;
		this.links = new LinkedPeers(window, relay as unknown as WebSocket, 1, (link: LinkedSocket) => {
			link.once("message", () => this.greet(link, link));
			// As attach() in server.ts: a DataModel's calls stay with it until its link goes.
			link.on("close", () => {
				if (link.lost) link.peer?.dispose("the playtest DataModel it ran in closed");
				else if (link.peer) dropped.hold(link.peer, "the Studio connection closed");
				if (link.peer) test.leave(link.peer, link.lost);
			});
		});
		window.links = this.links;
		dropped.giveBack(window);
		for (const [number, memory] of this.memories) {
			memory.send = number > 0 ? undefined : (message) => {
				if (this.connection === connection) this.cross(() => this.toServer(number, message));
			};
			if (number > 0) this.introduce(number, memory);
		}
		this.cross(() => test.linked());
	}

	/** As Relay.luau: the bridge hears of a DataModel at once, and which client it is when that has answered. Its connections can all go in between. */
	private introduce(number: number, memory: Memory): void {
		const { connection } = this;
		this.cross(() => this.links!.take(Buffer.from(`peer ${number} +`)));
		this.answered.delete(number);
		this.offers.delete(number);
		setTimeout(() => {
			if (this.connection !== connection || memory.gone) return;
			if (memory.player === undefined) {
				const { studioPlayer } = memory;
				memory.player = this.used.includes(studioPlayer) ? Math.max(...this.used) + 1 : studioPlayer;
				assert.ok(!this.used.includes(memory.player), "a number was given twice");
				this.used.push(memory.player);
			}
			this.cross(() => this.links!.take(Buffer.from(`peer ${number} ready ${TEST} ${memory.player}`)));
			this.answered.add(number);
			const path = this.offers.get(number);
			if (path) this.dial(number, path);
		}, this.roll() * 40);
	}

	/** As handleLinkedHello() in server.ts. */
	private greet(link: LinkedSocket, over: object): void {
		// Closing the link closed that socket too, and a hello on a closed one is ignored.
		if (link.readyState === link.CLOSED) return;
		if (link.peer) this.dropped.hold(link.peer, "its own socket dropped");
		const session = Object.assign(this.open(link.number, over, `peer ${link.number}`), { role: "client", player: link.player });
		link.peer = session;
		this.test.join(session, 0);
		session.notify(JSON.stringify({ id: "", method: "welcome", params: { player: session.player } }));
		this.dropped.giveBack(session);
	}

	/** As Transport/Link.luau: a socket if Studio gives it one, else the link. */
	private dial(number: number, path: string): void {
		const memory = this.memories.get(number);
		if (!memory) return;
		const link = openedAt(path);
		assert.equal(openedAt(path), undefined, "an address worked twice");
		// Studio refuses it one, or the bridge has already let go of the window it belongs to.
		if (this.roll() < 0.2 || !link) return this.overLink(number, memory);

		const { connection } = this;
		const crossOwn = (arrive: () => void) => setTimeout(() => {
			if (this.connection === connection && socket.readyState === 1) arrive();
		}, this.ownDelay);
		const socket = {
			OPEN: 1,
			readyState: 1,
			close: () => {},
			send: (text: string) => crossOwn(() => memory.receive(JSON.parse(text))),
		};
		this.own.set(number, socket);
		memory.send = (message) => crossOwn(() => this.toServer(number, message));
		crossOwn(() => void link.numbered.then(() => {
			if (this.connection === connection && socket.readyState === 1) this.greet(link, socket);
		}));
	}

	private overLink(number: number, memory: Memory): void {
		const { connection } = this;
		memory.send = (message) => {
			if (this.connection === connection) this.cross(() => this.toServer(number, message));
		};
		this.cross(() => this.links!.take(Buffer.from(`peer ${number} {}`)));
	}

	/** Its socket drops, which it hears of a little later, and only then does it go on over its link. */
	dropOwn(number: number): void {
		const socket = this.own.get(number);
		if (!this.isUp || !socket) return;
		const { connection } = this;
		this.own.delete(number);
		this.upSince.delete(number);
		socket.readyState = 2;
		setTimeout(() => {
			const memory = this.memories.get(number);
			if (this.connection === connection && memory) this.overLink(number, memory);
		}, this.roll() * 40);
	}

	private toServer(number: number, message: object): void {
		const session = this.sessions.get(number);
		// The server had let go of its window before its hello came.
		if (!session) return;
		const { method, params } = message as Message;
		if (method === "tool/ended") session.cancelled.delete(params.id);
		else if (method) session.handleProgress(params as never);
		else session.handleReply(message as JsonRpcResponse);
	}

	private open(number: number, socket: object, id: string): Session {
		const tools = [{ name: "echo", description: "", inputSchema: {}, timeoutMs: TOOL_TIMEOUT_MS }];
		const session = new Session(socket as WebSocket, id, "1", "Place", tools as never);
		this.sessions.set(number, session);
		this.upSince.set(number, Date.now());
		return session;
	}

	private toStudio(text: string): void {
		const [, number, body] = /^(?:peer (\d+) )?(.*)$/s.exec(text)!;
		const [, path] = /^socket ws:\/\/[^/]+(.*)$/.exec(body!) ?? [];
		// Its link keeps order, so it answers its window before it hears of the address.
		if (path && this.answered.has(Number(number))) this.dial(Number(number), path);
		else if (path) this.offers.set(Number(number), path);
		else if (body !== "-") this.memories.get(Number(number ?? 0))?.receive(JSON.parse(body!));
	}

	private disconnect(): void {
		this.connection = -1;
		this.upSince.clear();
		this.relay.readyState = 3;
		const next = this.roll() * 4_000;
		setTimeout(() => {
			this.connection = next;
			this.connect();
		}, next);
	}

	drop(): void {
		// The socket can be closing for a moment before anyone is told.
		this.relay.readyState = 2;
		setTimeout(() => {
			this.dropped.hold(this.sessions.get(0)!, "the Studio connection closed");
			// As the registry does to a session another one replaces.
			this.sessions.get(0)!.dispose("replaced by a new connection");
		}, this.roll() * 40);
		const { connection } = this;
		setTimeout(() => {
			if (this.connection === connection) this.disconnect();
		}, 40);
	}

	/** The bridge's process ends. Its sessions and timers die with it, and nobody hears from them again. */
	die(): void {
		this.bridgeDiedAt = Date.now();
		this.dropped = new DroppedCalls();
		this.sessions.clear();
		this.disconnect();
		this.loseBridge();
		this.onBridgeLost();
	}

	get isUp(): boolean {
		return this.relay.readyState === 1;
	}

	/** The DataModel itself goes, as when a player leaves. */
	lose(number: number): void {
		const memory = this.memories.get(number);
		if (!this.isUp || !memory) return;
		this.memories.delete(number);
		memory.send = undefined;
		memory.gone = true;
		this.cross(() => {
			this.links!.take(Buffer.from(`peer ${number} -`));
			assert.equal(this.sessions.get(number)?.hasPendingCalls ?? false, false, "a lost DataModel still holds calls");
		});
	}

	/** Another player joins, whom Studio may give the number of one that left. */
	join(): void {
		if (!this.isUp) return;
		const number = (this.linked += 1);
		const memory = new Memory(number, this.roll, this.events, this.roll() < 0.5 ? 1 : number);
		this.memories.set(number, memory);
		this.introduce(number, memory);
	}
}

/** Moves time in small steps, because a timer set during a tick counts from its end, and lets every promise settle in between. */
async function pass(t: TestContext, ms: number, done = () => false): Promise<void> {
	for (let left = ms; left > 0 && !done(); left -= STEP_MS) {
		t.mock.timers.tick(STEP_MS);
		await new Promise(setImmediate);
	}
}

test("through drops, cancels and lost bridges, each call runs at most once and only on the player it names, ends once with its own answer, and nothing starts or runs on after its end", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
	const endings = { answered: 0, recovered: 0, timedOut: 0, overdue: 0, cancelled: 0, unsure: 0, forgotten: 0, unkept: 0, closed: 0, nobody: 0 };

	for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS; seed += 1) {
		const roll = random(seed);
		const calls = new Map<string, { number: number; madeAt: number; ends: string[]; endedAt: number; runs: number }>();
		const forgotten = new Set<string>();
		const studio: Studio = new Studio(roll, {
			forgot: (word) => forgotten.add(word),
			ran: (word, by) => {
				const call = calls.get(word)!;
				assert.equal(by.player ?? 0, call.number, `seed ${seed}: call ${word} ran on another player`);
				call.runs += 1;
				assert.ok(call.ends.length === 0 || Date.now() - call.endedAt <= studio.delay + DEFER_MS + 2 * STEP_MS, `seed ${seed}: call ${word} started after its end`);
			},
			ended: (word, cancelled, by) => {
				const call = calls.get(word)!;
				if (call.ends.length === 0 || cancelled || studio.bridgeDiedAt >= call.madeAt) return;
				const couldHear = Date.now() - Math.max(call.endedAt, studio.upSince.get(by.number) ?? Infinity);
				assert.ok(couldHear <= 2 * studio.delay + 3 * STEP_MS, `seed ${seed}: call ${word} ran on for ${couldHear}ms after its end`);
			},
		});
		await pass(t, 100);

		for (let step = 0; step < 8; step += 1) {
			const number = Math.floor(roll() * 4);
			const word = `${seed}:${step}`;
			const call = { number, madeAt: Date.now(), ends: [] as string[], endedAt: 0, runs: 0 };
			calls.set(word, call);
			const caller = new AbortController();
			const limits = { signal: caller.signal, deadline: Date.now() + (roll() < 0.2 ? roll() * 2_000 : 60_000) };
			if (roll() < 0.2) setTimeout(() => caller.abort(new Error("cancelled")), roll() * 3_000);
			const end = (how: string) => {
				call.ends.push(how);
				call.endedAt = Date.now();
			};
			studio.link.call(String(number), { word }, undefined, limits).then(
				({ content: [block] }) => end(block?.type === "text" ? block.text : "nothing"),
				(error: Error) => end(error.message),
			);
			await pass(t, roll() * 600);
			const event = roll();
			if (event < 0.2 && studio.isUp) studio.drop();
			else if (event < 0.3 && studio.isUp) studio.die();
			else if (event < 0.5) studio.dropOwn(1 + Math.floor(roll() * 2));
			else if (event > 0.95) studio.lose(2);
			else if (event > 0.9) studio.join();
		}
		await pass(t, 30_000, () => [...calls.values()].every(({ ends }) => ends.length > 0));
		await pass(t, 200);

		for (const [word, { ends, runs, madeAt, number }] of calls) {
			const at = `seed ${seed}: call ${word}`;
			assert.equal(ends.length, 1, `${at} ended ${ends.length} times`);
			assert.ok(runs <= 1, `${at} ran ${runs} times`);
			const [end] = ends as [string];
			if (end === word) {
				assert.equal(runs, 1, at);
				endings[studio.bridgeDiedAt >= madeAt ? "recovered" : "answered"] += 1;
			} else if (end === FORGOTTEN) {
				assert.ok(forgotten.has(word) || (runs === 0 && number !== 0), `${at} was called unsure though Studio could tell`);
				endings.forgotten += 1;
			} else if (/too large to keep/.test(end)) endings.unkept += 1;
			else if (/may or may not have run/.test(end)) endings.unsure += 1;
			else if (end === "cancelled") endings.cancelled += 1;
			else if (end === "echo did not finish before its deadline" || end === "it did not start") endings.overdue += 1;
			else if (end === `echo did not respond within ${TOOL_TIMEOUT_MS}ms`) endings.timedOut += 1;
			else if (/^(client \d (left|hasn't come back)|this playtest has no client \d)/.test(end)) {
				assert.equal(runs, 0, at);
				endings.nobody += 1;
			} else {
				assert.match(end, /^(the playtest DataModel it ran in closed|the Studio connection closed before echo was sent, so it didn't run|no window, so it didn't run)$/, at);
				if (/didn't run/.test(end)) assert.equal(runs, 0, at);
				endings.closed += 1;
			}
		}
		for (const session of studio.sessions.values()) assert.equal(session.hasPendingCalls, false, `seed ${seed}: calls left over`);
		await pass(t, 5_000);
		for (const session of studio.sessions.values()) assert.ok(!session.isOpen || session.cancelled.size === 0, `seed ${seed}: a cancel is still waiting`);
	}
	assert.ok(Object.values(endings).every((count) => count > 0) && endings.answered > SEEDS * 0.8 && endings.recovered > SEEDS / 4, JSON.stringify(endings));
	t.diagnostic(JSON.stringify(endings));
});

test("a call that keeps reporting progress still ends at its deadline, and Studio is told", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
	const sent: { id?: string; method: string; params: { id?: string; remainingMs?: number } }[] = [];
	const socket = { OPEN: 1, readyState: 1, send: (text: string) => sent.push(JSON.parse(text)), close: () => {} };
	const session = new Session(socket as unknown as WebSocket, "window", "1", "Place", []);
	let end: string | undefined;
	session.call("build", {}, undefined, { signal: new AbortController().signal, deadline: Date.now() + 100_000 }).catch((error: Error) => {
		end = error.message;
	});
	for (let at = 0; at < 99_000; at += 9_000) {
		t.mock.timers.tick(9_000);
		await null;
		session.handleProgress({ id: sent[0]!.id, progress: 1 } as never);
	}
	assert.equal(end, undefined);
	t.mock.timers.tick(1_000);
	await null;
	await null;
	assert.equal(end, "build did not finish before its deadline");
	assert.equal(sent[0]!.params.remainingMs, 100_000);
	assert.deepEqual(sent.slice(1), [{ jsonrpc: "2.0", method: "tool/cancel", params: { id: sent[0]!.id } }]);
});

test("nothing is sent for a caller already gone, and a call on a closing socket waits for the next one", async () => {
	const sent: string[] = [];
	const socket = { OPEN: 1, readyState: 1, send: (text: string) => sent.push(text), close: () => {} };
	const session = new Session(socket as unknown as WebSocket, "window", "1", "Place", []);
	const gone = { signal: AbortSignal.abort(new Error("cancelled")), deadline: Date.now() + 1_000 };
	await assert.rejects(session.call("echo", {}, undefined, gone), /^Error: cancelled$/);
	socket.readyState = 2;
	const caller = new AbortController();
	const given = session.call("echo", {}, undefined, { signal: caller.signal, deadline: Date.now() + 1_000 });
	caller.abort(new Error("cancelled"));
	await assert.rejects(given, /^Error: cancelled$/);
	assert.equal(session.cancelled.size, 0, "Studio never had it, so it won't say that it ended");
	const waiting = session.call("echo", {});
	assert.deepEqual(sent, []);

	const dropped = new DroppedCalls();
	dropped.hold(session, "the connection closed");
	await assert.rejects(session.call("echo", {}), /closed before echo was sent, so it didn't run$/);
	socket.readyState = 1;
	const after = new Session(socket as unknown as WebSocket, "window", "1", "Place", []);
	dropped.giveBack(after);
	const { id } = JSON.parse(sent[0]!) as { id: string };
	after.handleReply({ jsonrpc: "2.0", id, result: { content: [] } });
	await waiting;
});

test("a plugin that comes back is asked what became of a call", async () => {
	const sent: { id: string; params: { again?: string } }[] = [];
	const socket = { OPEN: 1, readyState: 1, send: (text: string) => sent.push(JSON.parse(text)) } as unknown as WebSocket;
	const before = new Session(socket, "window", "1", "Place", []);
	const answer = before.call("echo", {});
	const { id } = sent.pop()!;
	const dropped = new DroppedCalls();
	dropped.hold(before, "the connection closed");
	const after = new Session(socket, "window", "1", "Place", []);
	dropped.giveBack(after);
	assert.deepEqual(sent.map((message) => [message.id, message.params.again]), [[id, "here"]]);
	after.handleReply({ jsonrpc: "2.0", id, result: { content: [] } });
	await answer;
	assert.equal(after.hasPendingCalls, false);
});

test("a replaced connection that closes later doesn't lose the calls it left", async () => {
	const sent: { method: string; id: string; params: { id: string } }[] = [];
	const socket = { OPEN: 1, readyState: 1, send: (text: string) => sent.push(JSON.parse(text)) };
	const open = () => new Session(socket as unknown as WebSocket, "window", "1", "Place", []);
	const before = open();
	const caller = new AbortController();
	const cancelled = before.call("echo", {}, undefined, { signal: caller.signal, deadline: Date.now() + 1_000 });
	const answer = before.call("echo", {});
	const [first, second] = sent.splice(0).map(({ id }) => id);

	const dropped = new DroppedCalls();
	socket.readyState = 3;
	dropped.hold(before, "the connection was replaced");
	caller.abort(new Error("cancelled"));
	await assert.rejects(cancelled, /^Error: cancelled$/);
	dropped.hold(before, "the connection closed");

	socket.readyState = 1;
	const after = open();
	dropped.giveBack(after);
	assert.deepEqual(sent.map(({ method, id, params }) => [method, id ?? params.id]), [["tool/cancel", first], ["tool/call", second]]);
	after.handleReply({ jsonrpc: "2.0", id: second!, result: { content: [] } });
	await answer;
});

test("a player that is neither a number nor a name is refused, rather than run the code in another one", async () => {
	const window = { isOpen: true, tests: { about: () => ({ live: true, peer: async () => ({}) }) } } as unknown as Session;
	for (const player of [1.5, true, [2]]) {
		const { target, problem } = await routeFor(window, { context: "client", player });
		assert.equal(target, undefined);
		assert.ok(problem?.endsWith(`or its player's name, not ${JSON.stringify(player)}`), problem);
	}
});
