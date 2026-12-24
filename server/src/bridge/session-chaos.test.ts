import assert from "node:assert/strict";
import { test } from "node:test";
import type { WebSocket } from "ws";
import type { IncomingMessage } from "../protocol.js";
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
