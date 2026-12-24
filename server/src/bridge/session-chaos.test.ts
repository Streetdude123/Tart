import assert from "node:assert/strict";
import { test } from "node:test";
import type { WebSocket } from "ws";
import type { IncomingMessage } from "../protocol.js";
import { DroppedCalls } from "./calls.js";
import { LinkedPeers } from "./links.js";
import { Playtest } from "./playtest.js";
import { Session } from "./session.js";

const SEEDS = 2_000;
const TOOL_TIMEOUT_MS = 1_000;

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

/**
 * One Studio window whose connection keeps dropping. Like the real plugin, it runs a call to the end whatever happens
 * to the socket the call came in on, then answers on whichever socket is open by then.
 */
class Window {
	session!: Session;

	constructor(private readonly roll: () => number) {
		this.connect();
	}

	private connect(): void {
		const socket = { OPEN: 1, readyState: 1, send: (text: string) => this.receive(JSON.parse(text)), close: () => {} };
		const tools = [{ name: "echo", description: "", inputSchema: {}, timeoutMs: TOOL_TIMEOUT_MS }];
		this.session = new Session(socket as unknown as WebSocket, "window", "1", "Place", tools as never);
	}

	private receive(call: { id: unknown; params: { arguments: { word: string } } }): void {
		const { word } = call.params.arguments;
		setTimeout(() => {
			if (this.roll() < 0.3) this.session.handleProgress({ id: call.id, progress: 1 } as never);
		}, this.roll() * 900);
		setTimeout(() => {
			const reply = { jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: word }] } };
			this.session.handleMessage(reply as unknown as IncomingMessage);
		}, this.roll() * 2_500);
	}

	reconnect(): void {
		this.session.dispose("the connection dropped");
		assert.equal(this.session.hasPendingCalls, false, "a dropped connection still holds calls");
		this.connect();
	}
}

test("through drops and delays, every call ends once and never with another call's answer", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const endings = { answered: 0, failed: 0 };

	for (let seed = 1; seed <= SEEDS; seed += 1) {
		const roll = random(seed);
		const window = new Window(roll);
		const calls = new Map<string, string[]>();
		for (let step = 0; step < 6; step += 1) {
			const word = `${seed}:${step}`;
			const ends: string[] = [];
			calls.set(word, ends);
			window.session.call("echo", { word }).then(
				({ content: [block] }) => ends.push(block?.type === "text" ? block.text : "nothing"),
				(error: Error) => ends.push(error.message),
			);
			t.mock.timers.tick(roll() * 800);
			if (roll() < 0.4) window.reconnect();
		}
		// Past every reply and timeout still to come: a call that hasn't ended by now never would.
		t.mock.timers.tick(10_000);
		await new Promise(setImmediate);

		for (const [word, ends] of calls) {
			assert.equal(ends.length, 1, `seed ${seed}: call ${word} ended ${ends.length} times`);
			if (ends[0] === word) endings.answered += 1;
			else {
				assert.match(ends[0] ?? "", /^(echo did not respond within 1000ms|the connection dropped)$/, `seed ${seed}: call ${word}`);
				endings.failed += 1;
			}
		}
	}
	assert.ok(endings.answered > SEEDS && endings.failed > SEEDS, JSON.stringify(endings));
});

const SLOW_TOOL_MS = 5_000;
const STEP_MS = 20;

const FORGOTTEN = "ran, but its answer is no longer kept";

type Call = { id: string; params: { arguments: { word: string }; again?: true } };

/** What one DataModel's plugin keeps, as Dispatch.luau does, except that it forgets sooner: a call it remembers never runs again. */
class Memory {
	readonly calls = new Map<string, { state: "running" | "finished"; word: string }>();
	/** Answers on whatever connection there is by then. */
	answer?: (reply: object) => void;

	constructor(
		private readonly roll: () => number,
		private readonly ran: (word: string) => void,
	) {}

	receive({ id, params }: Call): void {
		const before = this.calls.get(id);
		if (before) {
			if (before.state === "finished") this.reply(id, before.word);
			return;
		}
		if (params.again) {
			this.reply(id, FORGOTTEN);
			return;
		}
		const { word } = params.arguments;
		const call = { state: "running" as "running" | "finished", word };
		this.calls.set(id, call);
		this.ran(word);
		setTimeout(() => {
			call.state = "finished";
			this.reply(id, word);
			const finished = [...this.calls].filter(([, { state }]) => state === "finished");
			if (finished.length > 1) this.calls.delete(finished[0]![0]);
		}, this.roll() * 2_500);
	}

	known(): object {
		return Object.fromEntries([...this.calls].map(([id, { state }]) => [id, state]));
	}

	private reply(id: string, word: string): void {
		this.answer?.({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: word }] } });
	}
}

/**
 * A Studio window running a playtest, over the server's own Session, LinkedPeers and DroppedCalls. Everything between
 * the two sides takes time and keeps its order, and whatever is on the way when the window's connection drops is lost.
 */
class Studio {
	readonly sessions = new Map<number, Session>();
	private readonly dropped = new DroppedCalls();
	private readonly memories = new Map<number, Memory>();
	private links?: LinkedPeers;
	private connection = 0;
	private readonly delay: number;

	constructor(private readonly roll: () => number, ran: (word: string) => void) {
		this.delay = roll() * 60;
		for (const number of [0, 1, 2]) this.memories.set(number, new Memory(roll, ran));
		this.connect();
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
		const relay = { OPEN: 1, readyState: 1, close: () => {}, send: (text: string) => this.cross(() => this.toStudio(text)) };
		const window = this.open(0, relay, "window");
		const test = new Playtest(true);
		const known = new Map([...this.memories].map(([number, memory]) => [number, memory.known()]));
		this.links = new LinkedPeers(window, relay as unknown as WebSocket, () => test, (socket) => {
			socket.once("message", () => {
				this.dropped.giveBack(this.open(socket.number, socket, `peer ${socket.number}`), known.get(socket.number));
			});
			socket.on("close", () => {
				const session = this.sessions.get(socket.number);
				if (socket.lost) session?.dispose("the playtest DataModel it ran in closed");
				else if (session) this.dropped.hold(session, "the Studio connection closed");
			});
		});
		window.links = this.links;
		this.dropped.giveBack(window, this.memories.get(0)!.known());
		for (const [number, memory] of this.memories) {
			memory.answer = (reply) => {
				if (this.connection !== connection) return;
				this.cross(() => this.sessions.get(number)!.handleMessage(reply as IncomingMessage));
			};
			if (number === 0) continue;
			this.cross(() => {
				this.links!.take(Buffer.from(`peer ${number} +`));
				this.links!.take(Buffer.from(`peer ${number} {}`));
			});
		}
	}

	private open(number: number, socket: object, id: string): Session {
		const tools = [{ name: "echo", description: "", inputSchema: {}, timeoutMs: SLOW_TOOL_MS }];
		const session = new Session(socket as WebSocket, id, "1", "Place", tools as never);
		this.sessions.set(number, session);
		return session;
	}

	private toStudio(text: string): void {
		const [, number, body] = /^(?:peer (\d+) )?(.*)$/s.exec(text)!;
		if (body !== "-") this.memories.get(Number(number ?? 0))?.receive(JSON.parse(body!));
	}

	drop(): void {
		this.connection = -1;
		this.dropped.hold(this.sessions.get(0)!, "the Studio connection closed");
		// As the registry does to a session another one replaces.
		this.sessions.get(0)!.dispose("replaced by a new connection");
		const next = this.roll() * 4_000;
		setTimeout(() => {
			this.connection = next;
			this.connect();
		}, next);
	}

	/** The DataModel itself goes, as when a player leaves. */
	lose(number: number): void {
		const memory = this.memories.get(number);
		if (this.connection === -1 || !memory) return;
		this.memories.delete(number);
		memory.answer = undefined;
		this.cross(() => {
			this.links!.take(Buffer.from(`peer ${number} -`));
			assert.equal(this.sessions.get(number)?.hasPendingCalls ?? false, false, "a lost DataModel still holds calls");
		});
	}
}

test("over a window's links, each call runs at most once, ends once, and gets the answer it had", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	// In small steps, because a timer set during a tick counts from the end of that tick.
	const pass = (ms: number) => {
		for (let left = ms; left > 0; left -= STEP_MS) t.mock.timers.tick(STEP_MS);
	};
	const endings = { answered: 0, failed: 0, unsure: 0 };

	for (let seed = 1; seed <= SEEDS; seed += 1) {
		const roll = random(seed);
		const runs = new Map<string, number>();
		const studio = new Studio(roll, (word) => runs.set(word, (runs.get(word) ?? 0) + 1));
		const calls = new Map<string, string[]>();
		for (let step = 0; step < 8; step += 1) {
			const session = studio.sessions.get(Math.floor(roll() * 3));
			const word = `${seed}:${step}`;
			if (session?.isOpen) {
				const ends: string[] = [];
				calls.set(word, ends);
				session.call("echo", { word }).then(
					({ content: [block] }) => ends.push(block?.type === "text" ? block.text : "nothing"),
					(error: Error) => ends.push(error.message),
				);
			}
			pass(roll() * 600);
			const event = roll();
			if (event < 0.25 && studio.sessions.get(0)!.isOpen) studio.drop();
			else if (event > 0.95) studio.lose(2);
		}
		pass(20_000);
		await new Promise(setImmediate);

		for (const [word, ends] of calls) {
			assert.equal(ends.length, 1, `seed ${seed}: call ${word} ended ${ends.length} times`);
			const ran = runs.get(word) ?? 0;
			assert.ok(ran <= 1, `seed ${seed}: call ${word} ran ${ran} times`);
			const [end] = ends as [string];
			if (end === word) {
				assert.equal(ran, 1);
				endings.answered += 1;
			} else if (end === FORGOTTEN) assert.equal(ran, 1);
			else if (/may or may not have run/.test(end)) endings.unsure += 1;
			else {
				assert.match(end, /^(echo did not respond within 5000ms|the playtest DataModel it ran in closed)$/, `seed ${seed}: call ${word}`);
				endings.failed += 1;
			}
		}
		for (const session of studio.sessions.values()) assert.equal(session.hasPendingCalls, false, `seed ${seed}: calls left over`);
	}
	assert.ok(endings.answered > SEEDS * 2.5 && endings.unsure > 0, JSON.stringify(endings));
});

test("a call that never arrived is sent on under a new number, and only what isn't known is unsure", async () => {
	const sent: { id: string; params: { arguments: { word: string }; again?: true } }[] = [];
	const socket = { OPEN: 1, readyState: 1, send: (text: string) => sent.push(JSON.parse(text)) } as unknown as WebSocket;
	const open = () => new Session(socket, "window", "1", "Place", [{ name: "echo" }] as never);
	const before = open();
	const ends = ["forgotten", "running", "finished", "large", "lost"].map((word) =>
		before.call("echo", { word }).then(() => `${word} answered`, (error: Error) => `${word}: ${error.message}`));
	const [, running, finished, large, lost] = sent.splice(0).map(({ id }) => id) as [string, string, string, string, string];

	const dropped = new DroppedCalls();
	dropped.hold(before, "the connection closed");
	const after = open();
	dropped.giveBack(after, { [running]: "running", [finished]: "finished", [large]: "unkept" });

	assert.deepEqual(sent.map(({ params }) => [params.arguments.word, params.again]), [["finished", true], ["lost", undefined]]);
	assert.notEqual(sent[1]!.id, lost, "an old number would arrive after later ones");
	for (const id of [running, finished, sent[1]!.id]) after.handleMessage({ jsonrpc: "2.0", id, result: { content: [] } } as IncomingMessage);
	const [forgotten, ...rest] = await Promise.all(ends);
	assert.match(forgotten!, /may or may not have run/);
	assert.match(rest.splice(2, 1)[0]!, /ran to its end .* too large to keep/);
	assert.deepEqual(rest, ["running answered", "finished answered", "lost answered"]);
	assert.equal(after.hasPendingCalls, false);
});
