// Whether the game has seen an input call's work by the time the call returns.

import { client, ms, probe } from "./studio.mjs";

const CALLS = ["Hold", "Release", "Tap", "Move", "Click", "Drag", "Scroll", "Type", "Touch"];
const ROUNDS = 8;

export const input = {
	name: "input-seen",
	seconds: 20,
	proves: "the line right after each input call sees what the call did, and a press is down for at least one drawn frame",
	async run({ studio }) {
		const event = { at: 0, context: "client", blocking: true, code: probe("input", { rounds: ROUNDS }) };
		const { text } = await studio.tool("run_timeline", { players: 1, duration: 0, keepOpen: true, events: [event] }).catch((err) => ({ text: err.message }));
		const { wrong = {}, slowest = {} } = (await studio.luau("return tart.state.input", client(1))) ?? {};
		const problems = CALLS.filter((name) => wrong[name] || slowest[name] === undefined).map((name) => `${name}: ${wrong[name] ?? "never reached"}`);
		// A refused call or a frozen display is only in the timeline's notes.
		if (!/^PASS/.test(text) || /input: /.test(text)) problems.push(text);
		const times = Object.entries(slowest).map(([name, seconds]) => `${name} ${ms(seconds * 1000)}`);
		return { ok: problems.length === 0, value: [...problems, `slowest of ${ROUNDS}: ${times.join(", ")}`].join("; ") };
	},
};
