// Whether the game has seen an input call's work by the time the call returns.

import { client, ms } from "./studio.mjs";

const ROUNDS = 3;

export const input = {
	name: "input-seen",
	seconds: 4,
	proves: "the line right after each input call sees what the call did, and a press is down for at least one drawn frame, and a path shows every corner to a game that draws 7 frames a second; run_luau has it too, and lets go of what the code left down",
	async run({ studio }) {
		const { wrong = {}, slowest } = await studio.probe("input", { args: { rounds: ROUNDS }, ...client(1), timeoutSeconds: 40 });
		const problems = Object.entries(wrong).map(([name, why]) => `${name}: ${why}`);
		if (await studio.luau('return game:GetService("UserInputService"):IsKeyDown(Enum.KeyCode.W)', client(1))) problems.push("a key stayed down after the code that held it");
		const times = Object.entries(slowest).map(([name, seconds]) => `${name} ${ms(seconds * 1000)}`);
		return { ok: problems.length === 0, value: [...problems, `slowest of ${ROUNDS}: ${times.join(", ")}`].join("; ") };
	},
};

/** Whole without a duration: a slow event, its trailing effect, and a context that is done long before. */
export const timelineEnd = {
	name: "timeline-ends",
	seconds: 8,
	proves: "a timeline without duration ends a second after the last event of any context, gives back what an event and the assertion returned, and tart's names work without tart.",
	async run({ studio }) {
		const events = [
			{ at: 0, context: "server", code: "ctx.first = true" },
			{ at: 0, context: "client", code: "task.wait(3) input.Tap('F') ctx.Note('dot') ctx.late = 7 task.delay(0.5, function() ctx.trailing = true end) return 'back'" },
		];
		const startedAt = performance.now();
		const { data } = await studio.tool("run_timeline", { players: 1, keepOpen: true, events, assertion: "return ctx.late" });
		const took = performance.now() - startedAt;
		const bare = await studio.luau("return Shot == tart.Shot and Find == tart.Find", client(1));
		const ok = data.value === 7 && data.returned["client 1 at 0s"] === "back" && data.passed === undefined && data.ctx.trailing === true && data.notes.some((note) => note.includes("dot")) && took < 6_000 && bare === true;
		return { ok, value: `${ms(took)}, ${JSON.stringify(data)}; without tart.: ${bare}` };
	},
};
