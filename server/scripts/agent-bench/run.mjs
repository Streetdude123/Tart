#!/usr/bin/env node
// What a real agent pays and gets right on the same jobs with each product. First: mise run live -- --prepare, copy the plugins it names into Studio's plugins folder, and open .local/live/TartLiveFixtureBench.rbxl

import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { freePort } from "../harness.mjs";
import { ORIGINAL, REPO, preparedBuild } from "../live/build.mjs";
import { Refused, Studio } from "../live/studio.mjs";
import { EFFORT, MAX_TURNS, MODEL, Stopped, runAgent } from "./agent.mjs";
import { Place, difference } from "./place.mjs";
import { printReport } from "./report.mjs";
import { openWindow } from "./sim/window.mjs";
import { Sink } from "./sink.mjs";
import { answerIn, tasks } from "./tasks.mjs";

const USAGE = `node server/scripts/agent-bench/run.mjs [options]
  --repeats N     runs of each task with each product (3)
  --tasks a,b     only these (${tasks.map((task) => task.id).join(", ")})
  --products a,b  only these (original, this)
  --out DIR       where results and transcripts go; runs already in it are kept, so a stopped run goes on
  --scripted      no model: a scripted agent that is right, then one that is wrong, for each task
  --sim           a simulated Studio, in edit only
  --report DIR    the tables for results that exist
  --wait N        seconds to wait for Studio to connect (60)`;

const { values: options } = parseArgs({
	options: {
		repeats: { type: "string", default: "3" },
		tasks: { type: "string" },
		products: { type: "string", default: "original,this" },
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
	return tasks.filter((task) => (wanted ? wanted.includes(task.id) : true) && !(options.sim && task.game));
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

async function judge(task, run) {
	try {
		return task.check(run);
	} catch (err) {
		return { ok: false, why: `the check failed: ${err.message.split("\n")[0]}`, broken: true };
	}
}

/** Prepares the place, lets `attempt` work in it, and judges what it left behind. */
async function trial({ task, product, place, sink, attempt }) {
	const before = await place.reset(product);
	const outcome = await attempt();
	const { left, clean, detail } = await place.endTests();
	if (!clean) throw new Refused(`a playtest wouldn't end: ${detail}`);
	const after = await place.read();
	// The game posts as it runs, so nothing is still on its way by now.
	const run = { answer: answerIn(outcome.text ?? ""), before, after, events: [...sink.events] };
	const { ok, why, broken } = await judge(task, run);
	const infra = outcome.infra ?? (broken ? why : undefined);
	return {
		verdict: infra ? "infra" : ok ? "pass" : "fail",
		why: infra ?? (ok ? "" : outcome.ranOut ? `out of turns; ${why}` : why),
		answer: run.answer,
		leftPlaytest: left,
		leftBehind: difference(before, after).added,
		reports: run.events.length,
		...outcome,
		infra: undefined,
	};
}

const line = (record) => {
	const cost = record.inputTotal === undefined ? "" : `  ${(record.inputTotal / 1000).toFixed(1)}k in, ${record.output} out, ${record.calls} calls, ${(record.wallMs / 1000).toFixed(1)} s`;
	return `${record.verdict.padEnd(5)} ${record.task.padEnd(17)} ${record.product.padEnd(9)} ${String(record.repeat).padEnd(5)}${cost}${record.why ? `  ${record.why}` : ""}`;
};

async function main() {
	if (options.help) return say(USAGE);
	if (options.report) return printReport(readResults(options.report), say);

	const chosen = chosenTasks();
	const labels = options.products.split(",");
	const judgeLabel = "this";
	const builds = await Promise.all([...new Set([judgeLabel, ...labels])].map(buildFor));
	const tried = labels.map((label) => builds.find((build) => build.label === label));
	const out = options.out ?? join(REPO, ".local", "agent-bench", new Date().toISOString().slice(0, 16).replace(/[-:]/g, ""));
	mkdirSync(join(out, "transcripts"), { recursive: true });
	const done = new Set(readResults(out).filter((record) => record.verdict !== "infra").map(({ task, product, repeat }) => `${task} ${product} ${repeat}`));

	const sink = await Sink.open();
	const window = options.sim ? await openWindow(builds) : undefined;
	const bridges = new Bridges();
	let place;
	const cleanUp = async () => {
		await place?.endTests().catch(() => {});
		await bridges.close();
		window?.close();
		sink.close();
		if (options.sim) for (const build of builds) rmSync(build.home, { recursive: true, force: true, maxRetries: 5 });
	};
	process.once("SIGINT", () => void cleanUp().then(() => process.exit(130)));

	const attemptOne = async (task, build, repeat, attempt) => {
		if (done.has(`${task.id} ${build.label} ${repeat}`)) return;
		const studios = new Map();
		for (const each of builds) studios.set(each.label, await bridges.fresh(each));
		place = new Place(studios.get(judgeLabel), sink);
		const outcome = await trial({ task, product: build.label, place, sink, attempt: () => attempt(studios.get(build.label), build) });
		const { text, ...rest } = outcome;
		const record = { task: task.id, area: task.area, game: task.game, product: build.label, builtFrom: build.builtFrom, repeat, at: new Date().toISOString(), ...rest, said: text };
		appendFileSync(join(out, RESULTS), `${JSON.stringify(record)}\n`);
		say(line(record));
		return record;
	};

	try {
		if (options.scripted) {
			let surprises = 0;
			for (const task of chosen) {
				for (const build of tried) {
					for (const [which, wanted] of [["good", "pass"], ["bad", "fail"]]) {
						const record = await attemptOne(task, build, which, async (studio) => {
							try {
								return { text: await task[which](studio) };
							} catch (err) {
								return { infra: err.message.split("\n").slice(0, 2).join(" ") };
							}
						});
						if (record && record.verdict !== wanted) surprises += 1;
					}
				}
			}
			say(surprises === 0 ? "\nevery right answer passed and every wrong one failed" : `\n${surprises} came out the other way round`);
			process.exitCode = surprises === 0 ? 0 : 1;
			return;
		}
		say(`${chosen.length} tasks x ${options.repeats} x ${tried.length} products, ${MODEL} at ${EFFORT} effort, at most ${MAX_TURNS} turns; results in ${out}`);
		for (let repeat = 1; repeat <= Number(options.repeats); repeat++) {
			for (const [index, task] of chosen.entries()) {
				// Each goes first as often as the other, so a warm cache or a tired Studio favours neither.
				for (const build of (repeat + index) % 2 ? tried : tried.toReversed()) {
					const transcript = join(out, "transcripts", `${task.id}.${build.label}.${repeat}.jsonl`);
					await attemptOne(task, build, repeat, () => runAgent(build, task.prompt, transcript));
				}
			}
		}
		printReport(readResults(out), say);
	} finally {
		await cleanUp();
	}
}

await main().catch((err) => {
	const stopped = err instanceof Stopped;
	console.error(stopped ? `stopped: Claude can't be used right now (${err.message}). Run again with the same --out to go on.` : err instanceof Refused ? `refused: ${err.message}` : err);
	process.exitCode = stopped ? 3 : 2;
});
