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

/** Three contexts adding to one list and one table at the same moments, from events and from a handler that outlives its event. */
export const timelineTables = {
	name: "timeline-tables",
	seconds: 6,
	proves: "what server and client change in place in the same tables of ctx is all in the result, also from a handler after its event, and one that had to win is named",
	async run({ studio }) {
		const add = (who) => `local log = ctx:Await("log", 3) task.wait(0.3) for i = 1, 5 do table.insert(log, "${who}" .. i) ctx.state.${who} = i ctx.state.last = "${who}" task.wait(0.05) end`;
		const events = [
			{ at: 0, context: "plugin", code: 'ctx.state = {} ctx.log = {} ctx.Await("log")' },
			{ at: 0, context: "server", code: add("server") },
			{ at: 0, context: "client", code: `${add("client")} task.delay(0.5, function() table.insert(log, "late") end)` },
		];
		const { data } = await studio.tool("run_timeline", { players: 1, keepOpen: true, events });
		const wanted = [...["client", "server"].flatMap((who) => [1, 2, 3, 4, 5].map((at) => who + at)), "late"].sort();
		const isWhole = JSON.stringify([...data.ctx.log].sort()) === JSON.stringify(wanted) && data.ctx.state.server === 5 && data.ctx.state.client === 5;
		const isTold = data.notes.some((note) => /changed ctx\.state\.last at the same time/.test(note));
		return { ok: isWhole && isTold, value: `${JSON.stringify(data.ctx)}; ${data.notes.at(-1)}` };
	},
};

export const timelineLimits = {
	name: "timeline-limits",
	seconds: 10,
	proves: "a timeline held open by its duration says for how long, and one whose event failed still gives back ctx, what was returned and its picture",
	async run({ studio }) {
		const timeline = (args) => studio.raw(`return await studio.run_timeline(${JSON.stringify({ players: 1, keepOpen: true, ...args })});`, undefined, true);
		const held = await timeline({ duration: 5, events: [{ at: 0, context: "server", code: "return 1" }] });
		const failed = await timeline({
			events: [
				{ at: 0, context: "server", code: "ctx.log = {} table.insert(ctx.log, 'kept') return 'given'" },
				{ at: 0.2, context: "client", code: "tart.Shot('before') task.wait(0.3) error('on purpose')" },
			],
		});
		const problems = [
			!/every event had returned after 0\.\d+s, and duration held the run open for [45]\.\d+s more/.test(held.text) && `the held one said ${held.text}`,
			!["kept", "given", "on purpose", "wrote "].every((part) => failed.text.includes(part)) && `the failed one said ${failed.text}`,
			failed.images.length !== 1 && `the failed one gave ${failed.images.length} pictures`,
		].filter(Boolean);
		return { ok: problems.length === 0, value: problems.join("; ") || "both do" };
	},
};

export const timelineLong = {
	name: "timeline-long",
	seconds: 70,
	proves: "a timeline waits for a job of over a minute and gives back what it returned",
	async run({ studio }) {
		const { data } = await studio.tool("run_timeline", { players: 1, keepOpen: true, events: [{ at: 0, context: "client", code: "task.wait(64) return 'done'" }] });
		return { ok: data.returned["client 1 at 0s"] === "done", value: JSON.stringify(data) };
	},
};
