#!/usr/bin/env node
// What a real agent pays and gets right on the same jobs with each product, each run in a Studio that was opened for it and is gone afterwards.

import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { freePort } from "../harness.mjs";
import { BENCH, ORIGINAL, REPO, prepare, preparedBuild } from "../live/build.mjs";
import { CLOSED, FixtureWindows } from "../live/fixture-window.mjs";
import { putAway } from "../live/guard.mjs";
import { installedStudio } from "../live/passes.mjs";
import { Refused, Studio } from "../live/studio.mjs";
import { EFFORT, MAX_TURNS, MODEL, Stopped, runAgent } from "./agent.mjs";
import { keepAwake } from "./awake.mjs";
import { answerIn } from "./judge.mjs";
import { Place, difference } from "./place.mjs";
import { Chrrxs, RobloxServer, codeMode } from "./products.mjs";
import { printReport } from "./report.mjs";
import { openWindow } from "./sim/window.mjs";
import { Sink } from "./sink.mjs";
import { tasks } from "./tasks.mjs";

const PRODUCTS = ["this", "original", "roblox", "chrrxs"];
const JUDGE = "this";

const USAGE = `node server/scripts/agent-bench/run.mjs [options]
  --repeats N     runs of each task with each product (3)
  --tasks a,b     only these (${tasks.map((task) => task.id).join(", ")})
  --products a,b  only these (${PRODUCTS.join(", ")}): this repo, Gizmo in ${ORIGINAL}, Studio's own server and Chrrxs'
  --limit N       stop once the runs in DIR have cost this many dollars (10)
  --out DIR       where results and transcripts go; runs already in it are kept, so a stopped run goes on
  --scripted      no model: a scripted agent that is right, then one that is wrong, for each task, through this repo's build
  --sim           a simulated Studio, in edit only, without the two that have no simulated plugin
  --report A,B    the tables for results that exist; a run that is in both counts as it is in the last
  --wait N        seconds to wait for Studio to connect (60)`;

const { values: options } = parseArgs({
	options: {
		repeats: { type: "string", default: "3" },
		tasks: { type: "string" },
		products: { type: "string", default: PRODUCTS.join() },
		limit: { type: "string", default: "10" },
		out: { type: "string" },
		scripted: { type: "boolean" },
		sim: { type: "boolean" },
		report: { type: "string" },
		wait: { type: "string", default: "60" },
		help: { type: "boolean" },
	},
});

const say = (line) => console.log(line);
const RESULTS = "results.jsonl";
const readResults = (dir) => (existsSync(join(dir, RESULTS)) ? readFileSync(join(dir, RESULTS), "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);

function chosenTasks() {
	const wanted = options.tasks?.split(",");
	const unknown = wanted?.filter((id) => !tasks.some((task) => task.id === id)) ?? [];
	if (unknown.length > 0) throw new Refused(`no task called ${unknown.join(", ")}`);
	return tasks.filter((task) => (wanted ? wanted.includes(task.id) : true) && !(options.sim && (task.game || task.setup)));
}

async function buildFor(label) {
	const build = preparedBuild(label);
	if (!build) throw new Refused(`there's no prepared build of ${label}; run live/run.mjs --prepare first`);
	const own = { ...build, repo: label === "this" ? REPO : ORIGINAL };
	return options.sim ? { ...own, home: mkdtempSync(join(tmpdir(), "agent-bench-home-")), port: await freePort() } : own;
}

/** What a product remembers between sessions would help the next run, or mislead it. */
function forget(build) {
	for (const name of existsSync(build.home) ? readdirSync(build.home) : []) {
		if (name !== "token") rmSync(join(build.home, name), { recursive: true, force: true, maxRetries: 5 });
	}
}

/** The products' bridges, each a process of its own that agents' servers join, as a person's setup has it. */
class Bridges {
	#open = new Map();

	async fresh(build) {
		await this.#open.get(build.label)?.close();
		forget(build);
		const studio = new Studio(build);
		this.#open.set(build.label, studio);
		await studio.connect(Number(options.wait) * 1000);
		// Whatever the first call of a session costs, neither agent pays it.
		await studio.luau("return 1");
		return studio;
	}

	async close() {
		for (const studio of this.#open.values()) await studio.close();
	}
}

/** Studio's own server and Chrrxs', each with one process that stays, as in a person's setup. */
class Others {
	#open = new Map();
	#started = new Map();

	async start(labels) {
		if (!labels.includes("chrrxs")) return;
		const chrrxs = new Chrrxs();
		this.#started.set("chrrxs", chrrxs);
		await chrrxs.start();
	}

	/** Makes sure that an agent finds the fixture through it, and no other place. */
	async ready(label) {
		// It is the one that lists every window, whichever server may reach them.
		await (await this.#get("roblox")).ready();
		const product = await this.#get(label);
		await product.ready();
		return product;
	}

	async #get(label) {
		if (!this.#open.has(label)) {
			const product = this.#started.get(label) ?? new RobloxServer();
			this.#started.set(label, product);
			this.#open.set(label, product);
			await product.open();
		}
		return this.#open.get(label);
	}

	async close() {
		for (const product of this.#started.values()) await product.close();
	}
}

let isPrepared = false;
function prepareOnce() {
	if (!isPrepared) prepare(ORIGINAL);
	isPrepared = true;
}

/** A window with the benchmark's place and these products' plugins. `job` gets a promise that fails when it closes. */
async function inOwnWindow(labels, job) {
	const windows = new FixtureWindows();
	await windows.claim();
	windows.guard();
	const letSleep = keepAwake();
	const others = new Others();
	try {
		prepareOnce();
		if (labels.includes("chrrxs")) Chrrxs.preparePlugin();
		await windows.ready([...new Set([JUDGE, ...labels.filter((label) => label !== "roblox")])], 1, [BENCH]);
		const [window] = windows.all;
		await others.start(labels);
		const studio = new Studio(preparedBuild(JUDGE, BENCH));
		try {
			await window.arrive(() => studio.connect(Infinity), { withinMs: Number(options.wait) * 1000, say });
		} finally {
			await studio.close();
		}
		return await job(others, window.lost.then(() => Promise.reject(new Refused(`${CLOSED}; run again with the same --out to go on`))));
	} finally {
		letSleep();
		await others.close();
		if (windows.all.length === 0) windows.release();
		else await putAway(windows, say);
	}
}

/** What was compared, and with what. */
function noteVersions(out, { label, builtFrom }) {
	const file = join(out, "versions.json");
	const known = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
	const claude = execFileSync("claude", ["--version"], { encoding: "utf8" }).trim();
	const now = { at: new Date().toISOString(), model: MODEL, effort: EFFORT, maxTurns: MAX_TURNS, claude, studio: options.sim ? "simulated" : installedStudio(), products: { ...known.products, [label]: builtFrom } };
	writeFileSync(file, `${JSON.stringify(now, null, "\t")}\n`);
}

async function judge(task, run) {
	try {
		return task.check(run);
	} catch (err) {
		return { ok: false, why: `the check failed: ${err.message.split("\n")[0]}`, broken: true };
	}
}

/** Prepares the place, lets `attempt` work in it, and judges what it left behind. */
async function trial({ task, product, place, sink, attempt }) {
	const before = await place.reset(product, task.setup);
	const outcome = await attempt();
	const { left, clean, detail } = await place.endTests();
	if (!clean) throw new Refused(`a playtest wouldn't end: ${detail}`);
	const after = await place.read();
	// The game posts as it runs, so nothing is still on its way by now.
	const run = { answer: answerIn(outcome.text ?? ""), before, after, difference: difference(before, after), events: [...sink.events] };
	const { ok, why, broken } = await judge(task, run);
	const infra = outcome.infra ?? (broken ? why : undefined);
	return {
		verdict: infra ? "infra" : ok ? "pass" : "fail",
		why: infra ?? (ok ? "" : outcome.ranOut ? `out of turns; ${why}` : why),
		answer: run.answer,
		leftPlaytest: left,
		leftBehind: run.difference.added,
		reports: run.events.length,
		...outcome,
		infra: undefined,
	};
}

const line = (record) => {
	const cost = record.inputTotal === undefined ? "" : `  ${(record.inputTotal / 1000).toFixed(1)}k in, ${record.output} out, ${record.calls} calls, ${(record.wallMs / 1000).toFixed(1)} s`;
	return `${record.verdict.padEnd(5)} ${record.task.padEnd(16)} ${record.product.padEnd(8)} ${String(record.repeat).padEnd(5)}${cost}${record.why ? `  ${record.why}` : ""}`;
};

async function main() {
	if (options.help) return say(USAGE);
	if (options.report) return printReport(options.report.split(",").flatMap(readResults), say);

	const chosen = chosenTasks();
	const labels = options.scripted ? [JUDGE] : options.products.split(",").filter((label) => !options.sim || preparedBuild(label));
	const unknown = labels.filter((label) => !PRODUCTS.includes(label));
	if (unknown.length > 0) throw new Refused(`no product called ${unknown.join(", ")}`);
	const out = options.out ?? join(REPO, ".local", "agent-bench", new Date().toISOString().slice(0, 16).replace(/[-:]/g, ""));
	mkdirSync(join(out, "transcripts"), { recursive: true });
	const inWindow = (runs, needed) => inOwnWindow(needed, (others, closed) => Promise.race([runAll(runs, needed, out, others), closed]));
	if (options.scripted) {
		const runs = chosen.flatMap((task) => ["good", "bad"].map((repeat) => ({ task, label: JUDGE, repeat })));
		await (options.sim ? runAll(runs, labels, out) : inWindow(runs, labels));
		const surprises = readResults(out).filter(({ repeat, verdict }) => verdict !== (repeat === "good" ? "pass" : "fail")).length;
		say(surprises === 0 ? "\nevery right answer passed and every wrong one failed" : `\n${surprises} came out the other way round`);
		process.exitCode = surprises === 0 ? 0 : 1;
		return;
	}

	say(`${chosen.length} tasks x ${options.repeats} x ${labels.length} products, ${MODEL} at ${EFFORT} effort, at most ${MAX_TURNS} turns and $${options.limit}; results in ${out}`);
	const runs = agentRuns(chosen, labels, out);
	if (options.sim) await runAll(runs, labels, out);
	// Studio keeps its output for as long as it is open, and an agent that reads it would pay for what earlier runs wrote there.
	else for (const run of runs) await inWindow([run], [run.label]);
	printReport(readResults(out), say);
}

/** What is still to be run. Each product goes first as often as any other, so a warm cache or a tired computer favours none. */
function agentRuns(chosen, labels, out) {
	const done = new Set(readResults(out).filter((record) => record.verdict !== "infra").map(({ task, product, repeat }) => `${task} ${product} ${repeat}`));
	const runs = [];
	for (let repeat = 1; repeat <= Number(options.repeats); repeat++) {
		for (const [index, task] of chosen.entries()) {
			const first = (repeat + index) % labels.length;
			for (const label of [...labels.slice(first), ...labels.slice(0, first)]) if (!done.has(`${task.id} ${label} ${repeat}`)) runs.push({ task, label, repeat });
		}
	}
	return runs;
}

async function runAll(runs, labels, out, others) {
	const builds = new Map();
	for (const label of new Set([JUDGE, ...labels])) if (label === "this" || label === "original") builds.set(label, await buildFor(label));
	const sink = await Sink.open();
	const window = options.sim ? await openWindow([...builds.values()]) : undefined;
	const bridges = new Bridges();
	const noted = new Set();
	let place;
	const cleanUp = async () => {
		await place?.endTests().catch(() => {});
		await bridges.close();
		window?.close();
		sink.close();
		if (options.sim) for (const build of builds.values()) rmSync(build.home, { recursive: true, force: true, maxRetries: 5 });
	};
	const interrupted = () => void cleanUp().then(() => process.exit(130));
	process.once("SIGINT", interrupted);

	const attemptOne = async ({ task, label, repeat }, attempt) => {
		const judge = await bridges.fresh(builds.get(JUDGE));
		const own = label === JUDGE ? judge : builds.has(label) ? await bridges.fresh(builds.get(label)) : undefined;
		const product = own ? codeMode(builds.get(label)) : await others.ready(label);
		if (!noted.has(label)) noteVersions(out, product);
		noted.add(label);
		place = new Place(judge, sink);
		const outcome = await trial({ task, product: label, place, sink, attempt: () => attempt(own, product) });
		const { text, ...rest } = outcome;
		const record = { task: task.id, group: task.group, area: task.area, game: task.game, product: label, builtFrom: product.builtFrom, repeat, at: new Date().toISOString(), ...rest, said: text };
		appendFileSync(join(out, RESULTS), `${JSON.stringify(record)}\n`);
		say(line(record));
	};

	try {
		for (const run of runs) {
			const { task, label, repeat } = run;
			if (options.scripted) {
				await attemptOne(run, async (studio) => {
					try {
						return { text: await task[repeat](studio) };
					} catch (err) {
						return { infra: err.message.split("\n").slice(0, 2).join(" ") };
					}
				});
				continue;
			}
			const spent = readResults(out).reduce((sum, record) => sum + (record.costUsd ?? 0), 0);
			if (spent >= Number(options.limit)) throw new Refused(`the runs so far cost $${spent.toFixed(2)}, and the limit is $${options.limit}; raise it and use the same --out to go on`);
			await attemptOne(run, (_, product) => runAgent(product, task.prompt, join(out, "transcripts", `${task.id}.${label}.${repeat}.jsonl`)));
		}
	} finally {
		process.off("SIGINT", interrupted);
		await cleanUp();
	}
}

await main().catch((err) => {
	const stopped = err instanceof Stopped;
	console.error(stopped ? `stopped: Claude can't be used right now (${err.message}). Run again with the same --out to go on.` : err instanceof Refused ? `refused: ${err.message}` : err);
	process.exitCode = stopped ? 3 : 2;
});
