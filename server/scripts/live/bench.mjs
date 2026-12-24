// The same jobs on whichever build is connected: how long an agent waits, and how much text it gets back.

import { median, percentile } from "./studio.mjs";

const SOLO_STARTS = 3;

const luau = (where, code) => tool("run_luau", { code, ...where });
const tool = (name, args, rounds) => ({ rounds, code: `return await studio.${name}(${JSON.stringify(args)});` });

// Enough of each for a p95 that isn't just the slowest one.
const ROUNDS = 40;
const ENOUGH_FOR_P95 = 20;
// By how much a number may grow before it counts as worse.
const WORSE = { p50: { share: 1.1, by: 1 }, p95: { share: 1.25, by: 3 }, chars: { share: 1.05, by: 20 } };

/** The calls every context answers, so edit, server and client can be compared too. */
function everywhere(side, where) {
	const calls = {
		"run_luau": luau(where, "return workspace:GetChildren()"),
		"run_luau, 20 prints": luau(where, "for index = 1, 20 do print(index) end"),
		"run_luau, 200 rows": luau(where, "local rows = {} for index = 1, 200 do rows[index] = { index = index } end return rows"),
		"get_logs": tool("get_logs", where),
		"get_tree of Workspace": tool("get_tree", { root: "Workspace", ...where }),
	};
	return Object.fromEntries(Object.entries(calls).map(([name, job]) => [`${side}: ${name}`, job]));
}

const EDIT = {
	...everywhere("edit", {}),
	"capture_view, 2 views": tool("capture_view", { angles: ["front", "iso"] }, 3),
};
const LIVE = {
	...everywhere("server", { context: "server" }),
	...everywhere("client", { context: "client", player: 1 }),
	"3-second timeline": tool(
		"run_timeline",
		{
			keepOpen: true,
			duration: 0,
			events: [
				{ at: 0, context: "server", code: "ctx.first = 1" },
				{ at: 3, context: "client", code: "ctx.last = 1" },
			],
			assertion: "return ctx.first == 1 and ctx.last == 1",
		},
		2,
	),
};

async function measure(studio, jobs, rows, usual) {
	for (const [name, { rounds = usual, code }] of Object.entries(jobs)) {
		const samples = [];
		let chars;
		try {
			// The first call of a kind pays for loading, which an agent meets once.
			await studio.raw(code);
			for (let round = 0; round < rounds; round++) {
				const startedAt = performance.now();
				const { text } = await studio.raw(code);
				samples.push(performance.now() - startedAt);
				chars = text.length;
			}
			rows[name] = { p50: percentile(samples, 0.5), p95: rounds >= ENOUGH_FOR_P95 ? percentile(samples, 0.95) : undefined, chars };
		} catch (err) {
			rows[name] = { problem: err.message.split("\n")[0].slice(0, 100) };
		}
	}
}

export async function bench(studio, say, rounds = ROUNDS) {
	const rows = {};
	try {
		await measure(studio, EDIT, rows, rounds);
		const starts = [];
		const stops = [];
		await studio.start();
		await measure(studio, LIVE, rows, rounds);
		await studio.stop();
		for (let round = 0; round < SOLO_STARTS; round++) {
			starts.push(await studio.start());
			stops.push(await studio.stop());
			if (stops.at(-1).gone === undefined) throw new Error("a playtest wouldn't end, so the rest wasn't timed");
		}
		rows["playtest start"] = { p50: median(starts) };
		rows["playtest stop, answered"] = { p50: median(stops.map((stop) => stop.answered)) };
		rows["playtest stop, really gone"] = { p50: median(stops.map((stop) => stop.gone)) };
	} finally {
		const { clean, detail } = await studio.cleanUp();
		say(`${clean ? "pass" : "FAIL"}  clean  ${detail}`);
		if (!clean) process.exitCode = 1;
	}
	return rows;
}

/** What got slower or longer from `before` to `after` by more than chance does, as "p50 +20%". */
function worsened(before, after) {
	if (!before || before.problem) return [];
	if (after.problem) return ["now fails"];
	return Object.entries(WORSE)
		.filter(([at, more]) => after[at] > before[at] * more.share && after[at] - before[at] > more.by)
		.map(([at]) => `${at} +${Math.round((after[at] / before[at] - 1) * 100)}%`);
}

bench.print = (results, say) => {
	const cell = (row) => {
		if (!row || row.problem) return "failed".padStart(28);
		const p95 = row.p95 === undefined ? "" : ` / ${row.p95.toFixed(1)}`;
		return `${row.p50.toFixed(1)}${p95} ms${row.chars === undefined ? "" : `, ${row.chars} ch`}`.padStart(28);
	};
	const names = [...new Set(results.flatMap(([, rows]) => Object.keys(rows)))];
	const marks = new Map(names.map((name) => [name, results.length < 2 ? [] : worsened(results[0][1][name], results.at(-1)[1][name] ?? { problem: "wasn't timed" })]));
	say(`\n${"p50 / p95, reply characters".padEnd(30)}${results.map(([label]) => label.padStart(28)).join("")}`);
	for (const name of names) {
		const mark = marks.get(name);
		say(`${name.padEnd(30)}${results.map(([, rows]) => cell(rows[name])).join("")}${mark.length ? `  WORSE: ${mark.join(", ")}` : ""}`);
	}
	if (results.length > 1) {
		const worse = names.filter((name) => marks.get(name).length > 0);
		say(worse.length ? `\n${worse.length} of ${names.length} got worse: ${worse.join("; ")}` : `\nnone of ${names.length} got worse`);
	}
	for (const [label, rows] of results) {
		for (const [name, { problem }] of Object.entries(rows)) if (problem) say(`${label}, ${name}: ${problem}`);
	}
};
