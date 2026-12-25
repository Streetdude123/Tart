// Whether the game has seen an input call's work by the time the call returns.

import { client, ms, probe, problem } from "./studio.mjs";

const CALLS = ["Hold", "Release", "Tap", "Move", "Click", "Drag", "Scroll", "Type", "Touch"];
const ROUNDS = 3;

export const input = {
	name: "input-seen",
	seconds: 4,
	proves: "the line right after each input call sees what the call did, and a press is down for at least one drawn frame",
	async run({ studio }) {
		const event = { at: 0, context: "client", blocking: true, code: probe("input", { rounds: ROUNDS }) };
		const { data, text = JSON.stringify(data) } = await studio.tool("run_timeline", { players: 1, duration: 0, keepOpen: true, events: [event] }).catch((err) => ({ text: err.message }));
		const { wrong = {}, slowest = {} } = (await studio.luau("return tart.state.input", client(1))) ?? {};
		const problems = CALLS.filter((name) => wrong[name] || slowest[name] === undefined).map((name) => `${name}: ${wrong[name] ?? "never reached"}`);
		// A refused call or a frozen display is only in the timeline's notes.
		if (!data?.passed || /input: /.test(text)) problems.push(text);
		const times = Object.entries(slowest).map(([name, seconds]) => `${name} ${ms(seconds * 1000)}`);
		return { ok: problems.length === 0, value: [...problems, `slowest of ${ROUNDS}: ${times.join(", ")}`].join("; ") };
	},
};

/** Whole without a duration: a slow event, its trailing effect, and a context that is done long before. */
export const timelineEnd = {
	name: "timeline-ends",
	seconds: 8,
	proves: "a timeline without duration ends a second after the last event of any context, gives back what the assertion returned, and code that forgets tart. is told so",
	async run({ studio }) {
		const events = [
			{ at: 0, context: "server", code: "ctx.first = true" },
			{ at: 0, context: "client", code: "task.wait(3) input.Tap('F') ctx.Note('dot') ctx.late = 7 task.delay(0.5, function() ctx.trailing = true end)" },
		];
		const startedAt = performance.now();
		const { data } = await studio.tool("run_timeline", { players: 1, keepOpen: true, events, assertion: "return ctx.late" });
		const took = performance.now() - startedAt;
		const lost = await studio.luau("task.wait()\nShot('x')", client(1)).then(() => "nothing", problem);
		const ok = data.value === 7 && data.passed === undefined && data.ctx.trailing === true && data.notes.some((note) => note.includes("dot")) && took < 6_000 && lost.includes("Shot is tart.Shot");
		return { ok, value: `${ms(took)}, ${JSON.stringify(data)}; without tart.: ${lost}` };
	},
};
