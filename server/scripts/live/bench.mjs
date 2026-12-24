// The same jobs on whichever build is connected: how long an agent waits, and how much text it gets back.

import { median } from "./studio.mjs";

const SOLO_STARTS = 3;

const luau = (where) => ({ rounds: 10, code: `return await studio.run_luau(${JSON.stringify({ code: "return workspace:GetChildren()", ...where })});` });
const tool = (name, args, rounds) => ({ rounds, code: `return await studio.${name}(${JSON.stringify(args)});` });

const EDIT = {
	"run_luau in edit": luau({}),
	"get_tree of Workspace": tool("get_tree", { root: "Workspace" }, 5),
	"capture_view, 2 views": tool("capture_view", { angles: ["front", "iso"] }, 3),
};
const LIVE = {
	"run_luau in server": luau({ context: "server" }),
	"run_luau in client": luau({ context: "client", player: 1 }),
	"get_logs of server": tool("get_logs", { context: "server" }, 5),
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

async function measure(studio, jobs, rows) {
	for (const [name, { rounds, code }] of Object.entries(jobs)) {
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
			rows[name] = { ms: median(samples), chars };
		} catch (err) {
			rows[name] = { problem: err.message.split("\n")[0].slice(0, 100) };
		}
	}
}

export async function bench(studio, say) {
	const rows = {};
	try {
		await measure(studio, EDIT, rows);
		const starts = [];
		const stops = [];
		await studio.start();
		await measure(studio, LIVE, rows);
		await studio.stop();
		for (let round = 0; round < SOLO_STARTS; round++) {
			starts.push(await studio.start());
			stops.push(await studio.stop());
			if (stops.at(-1).gone === undefined) throw new Error("a playtest wouldn't end, so the rest wasn't timed");
		}
		rows["playtest start"] = { ms: median(starts) };
		rows["playtest stop, answered"] = { ms: median(stops.map((stop) => stop.answered)) };
		rows["playtest stop, really gone"] = { ms: median(stops.map((stop) => stop.gone)) };
	} finally {
		const { clean, detail } = await studio.cleanUp();
		say(`${clean ? "pass" : "FAIL"}  clean  ${detail}`);
		if (!clean) process.exitCode = 1;
	}
	return rows;
}

bench.print = (results, say) => {
	const cell = (row) => (row?.problem || !row ? "failed" : `${row.ms.toFixed(0)} ms${row.chars === undefined ? "" : `, ${row.chars} ch`}`).padStart(20);
	say(`\n${"median, reply characters".padEnd(28)}${results.map(([label]) => label.padStart(20)).join("")}`);
	for (const name of new Set(results.flatMap(([, rows]) => Object.keys(rows)))) {
		say(`${name.padEnd(28)}${results.map(([, rows]) => cell(rows[name])).join("")}`);
	}
	for (const [label, rows] of results) {
		for (const [name, { problem }] of Object.entries(rows)) if (problem) say(`${label}, ${name}: ${problem}`);
	}
};
