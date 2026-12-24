import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { WebSocket } from "ws";
import type { IncomingMessage } from "../protocol.js";
import { Session } from "./session.js";

const SEEDS = 2_000;
const TOOL_TIMEOUT_MS = 1_000;
const STEP_MS = 25;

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
 * to the socket the call came in on, then answers on whichever socket is open by then. A call it hasn't begun yet is
 * dropped with its socket, when it is cancelled, or when its time is over.
 */
class Window {
	session!: Session;
	private readonly waiting = new Map<unknown, NodeJS.Timeout>();

	constructor(private readonly roll: () => number, private readonly onStart: (word: string) => void) {
		this.connect();
	}

	private connect(): void {
		const socket = { OPEN: 1, readyState: 1, send: (text: string) => this.receive(JSON.parse(text)), close: () => {} };
		const tools = [{ name: "echo", description: "", inputSchema: {}, timeoutMs: TOOL_TIMEOUT_MS }];
		this.session = new Session(socket as unknown as WebSocket, "window", "1", "Place", tools as never);
	}

	private receive({ id, method, params }: { id: unknown; method: string; params: { id: unknown; remainingMs: number; arguments: { word: string } } }): void {
		if (method === "tool/cancel") {
			clearTimeout(this.waiting.get(params.id));
			return;
		}
		const startsIn = this.roll() * 1_500;
		if (startsIn < params.remainingMs) this.waiting.set(id, setTimeout(() => this.start(id, params.arguments.word), startsIn));
	}

	private start(id: unknown, word: string): void {
		this.waiting.delete(id);
		this.onStart(word);
		setTimeout(() => {
			if (this.roll() < 0.5) this.session.handleProgress({ id, progress: 1 } as never);
		}, this.roll() * 900);
		setTimeout(() => {
			const reply = { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: word }] } };
			this.session.handleMessage(reply as unknown as IncomingMessage);
		}, this.roll() * 2_000);
	}

	reconnect(): void {
		this.session.dispose("the connection dropped");
		assert.equal(this.session.hasPendingCalls, false, "a dropped connection still holds calls");
		for (const timer of this.waiting.values()) clearTimeout(timer);
		this.connect();
	}
}

/** Moves time in small steps, so whoever was told something has heard it before the next step. */
async function pass(t: TestContext, ms: number): Promise<void> {
	for (let left = ms; left > 0; left -= STEP_MS) {
		t.mock.timers.tick(Math.min(STEP_MS, left));
		await null;
		await null;
	}
}

test("through drops, delays and cancels, every call ends once, never with another's answer, and nothing starts after its end", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
	const endings = { answered: 0, timedOut: 0, dropped: 0, cancelled: 0, overdue: 0 };

	for (let seed = 1; seed <= SEEDS; seed += 1) {
		const roll = random(seed);
		const calls = new Map<string, string[]>();
		const window = new Window(roll, (word) => assert.deepEqual(calls.get(word), [], `seed ${seed}: call ${word} started after its end`));
		for (let step = 0; step < 6; step += 1) {
			const word = `${seed}:${step}`;
			const ends: string[] = [];
			calls.set(word, ends);
			const caller = new AbortController();
			const limits = { signal: caller.signal, deadline: Date.now() + (roll() < 0.3 ? roll() * 2_000 : 60_000) };
			if (roll() < 0.3) setTimeout(() => caller.abort(new Error("cancelled")), roll() * 2_000);
			window.session.call("echo", { word }, undefined, limits).then(
				({ content: [block] }) => ends.push(block?.type === "text" ? block.text : "nothing"),
				(error: Error) => ends.push(error.message),
			);
			await pass(t, roll() * 800);
			if (roll() < 0.4) window.reconnect();
		}
		// Past every reply and timeout still to come: a call that hasn't ended by now never would.
		await pass(t, 5_000);

		for (const [word, ends] of calls) {
			assert.equal(ends.length, 1, `seed ${seed}: call ${word} ended ${ends.length} times`);
			const [end] = ends;
			if (end === word) endings.answered += 1;
			else if (end === "cancelled") endings.cancelled += 1;
			else if (end === "the connection dropped") endings.dropped += 1;
			else if (end === "echo did not finish before its deadline") endings.overdue += 1;
			else {
				assert.equal(end, "echo did not respond within 1000ms", `seed ${seed}: call ${word}`);
				endings.timedOut += 1;
			}
		}
	}
	for (const count of Object.values(endings)) assert.ok(count > SEEDS / 4, JSON.stringify(endings));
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

test("nothing is sent for a caller already gone, or on a socket that is closing", async () => {
	const sent: string[] = [];
	const socket = { OPEN: 1, readyState: 1, send: (text: string) => sent.push(text), close: () => {} };
	const session = new Session(socket as unknown as WebSocket, "window", "1", "Place", []);
	const gone = { signal: AbortSignal.abort(new Error("cancelled")), deadline: Date.now() + 1_000 };
	await assert.rejects(session.call("echo", {}, undefined, gone), /^Error: cancelled$/);
	socket.readyState = 2;
	await assert.rejects(session.call("echo", {}), /session for Place is closed$/);
	assert.deepEqual(sent, []);
	assert.equal(session.hasPendingCalls, false);
});
