// The same jobs on whichever build is connected: how long an agent waits, and how much text it gets back.

import { setTimeout as delay } from "node:timers/promises";
import { COMPARING } from "./build.mjs";
import { median, percentile, sleep } from "./studio.mjs";

const SOLO_STARTS = 3;
const HUNG_MS = 20_000;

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

/** One build that never answers must not keep the other from being timed. */
async function answered(call) {
	const waiting = new AbortController();
	const hung = delay(HUNG_MS, undefined, { signal: waiting.signal }).then(() => {
		throw new Error(`no answer in ${HUNG_MS / 1000} s`);
	});
	try {
		return await Promise.race([call, hung]);
	} finally {
		waiting.abort();
		hung.catch(() => {});
	}
}

/** Takes the builds in turn within each round, so whatever else this computer does hits them alike. */
async function measure(builds, jobs, usual) {
	for (const [name, { rounds = usual, code }] of Object.entries(jobs)) {
		const timed = builds.map((build) => ({ ...build, samples: [], chars: undefined }));
		const attempt = async (build, record) => {
			if (build.rows[name]?.problem) return;
			try {
				const startedAt = performance.now();
				const { text } = await answered(build.studio.raw(code));
				if (!record) return;
				build.samples.push(performance.now() - startedAt);
				build.chars = text.length;
			} catch (err) {
				build.rows[name] = { problem: err.message.split("\n")[0].slice(0, 100) };
			}
		};
		// The first call of a kind pays for loading, which an agent meets once.
		for (const build of timed) await attempt(build, false);
		for (let round = 0; round < rounds; round++) {
			for (const build of round % 2 ? timed.toReversed() : timed) await attempt(build, true);
		}
		for (const { rows, samples, chars } of timed) {
			rows[name] ??= { p50: percentile(samples, 0.5), p95: rounds >= ENOUGH_FOR_P95 ? percentile(samples, 0.95) : undefined, chars };
		}
	}
}

/** The build that didn't start the playtest hears of its server and client a little later. */
async function answersInTest(studio) {
	const until = Date.now() + 15_000;
	for (const where of [{ context: "server" }, { context: "client", player: 1 }]) {
		while (!(await studio.luau("return true", where).catch(() => false)) && Date.now() < until) await sleep(250);
	}
}

/** The original can lose its own test and then can't end it. `other` does, and that stop goes untimed. */
async function stopped(studio, other) {
	try {
		return await studio.stop();
	} catch (err) {
		if (!(await other.cleanUp()).clean) throw err;
		studio.mayBeRunning = false;
	}
}

/** `studios` is one [label, Studio] for each build, all in the same window. Returns [label, rows] for each. */
export async function bench(studios, say, rounds = ROUNDS) {
	const builds = studios.map(([label, studio]) => ({ label, studio, rows: {}, starts: [], stops: [] }));
	const compare = (on) => builds.at(-1).studio.luau(`workspace:SetAttribute("${COMPARING}", ${on ? "true" : "nil"})`);
	try {
		await compare(true);
		await measure(builds, EDIT, rounds);
		await builds.at(-1).studio.start();
		for (const { studio } of builds) await answersInTest(studio);
		await measure(builds, LIVE, rounds);
		await builds.at(-1).studio.stop();
		for (let round = 0; round < SOLO_STARTS; round++) {
			for (const { studio, starts, stops } of round % 2 ? builds.toReversed() : builds) {
				starts.push(await studio.start());
				const stop = await stopped(studio, builds.at(-1).studio);
				if (stop) stops.push(stop);
				if (stop && stop.gone === undefined) throw new Error("a playtest wouldn't end, so the rest wasn't timed");
			}
		}
		for (const { rows, starts, stops } of builds) {
			rows["playtest start"] = { p50: median(starts) };
			const row = (of) => (stops.length > 0 ? { p50: median(stops.map(of)) } : { problem: "it couldn't end its own test" });
			rows["playtest stop, answered"] = row((stop) => stop.answered);
			rows["playtest stop, really gone"] = row((stop) => stop.gone);
		}
	} finally {
		for (const { studio } of builds) {
			const { clean, detail } = await studio.cleanUp();
			say(`${clean ? "pass" : "FAIL"}  clean  ${detail}`);
			if (!clean) process.exitCode = 1;
		}
		await compare(false).catch((err) => say(`FAIL  the place still says it is comparing: ${err.message.split("\n")[0]}`));
	}
	return builds.map(({ label, rows }) => [label, rows]);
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
