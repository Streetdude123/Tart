#!/usr/bin/env node
// Checks what only a real Studio can answer. First: node server/scripts/live/run.mjs --prepare

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { bench } from "./bench.mjs";
import { FIXTURE_FILE, ORIGINAL, OUT, REPO, prepare, preparedBuild } from "./build.mjs";
import { phases } from "./checks.mjs";
import { FACTS_FILE, Facts } from "./facts.mjs";
import { Refused, Studio } from "./studio.mjs";

const USAGE = `node server/scripts/live/run.mjs [options]
  --prepare         build the fixture place and the test plugins, then say what to install; needs no Studio
  --list            every check, what it proves and what each phase opens
  --only a,b        these checks or phases (${phases.map((phase) => phase.name).join(", ")})
  --starts N        solo starts to measure (10)
  --rounds N        calls of each kind in --bench (40), and plain rounds in settle-in-test (500)
  --allow-capture   ask Studio for screenshot permission first; someone has to click Allow
  --record FILE     save the facts checks' answers, with the Studio version, over the ones in FILE
                    (${FACTS_FILE} is what the offline tests read)
  --bench           time the same jobs on the original repo and this one instead
  --wait N          seconds to wait for the fixture to connect (60)
  --original DIR    the repo to compare with (${ORIGINAL})
  --port, --home, --dist   use a server of your own instead of the prepared one`;

const { values: options } = parseArgs({
	options: {
		prepare: { type: "boolean" },
		list: { type: "boolean" },
		only: { type: "string" },
		starts: { type: "string", default: "10" },
		rounds: { type: "string" },
		"allow-capture": { type: "boolean" },
		record: { type: "string" },
		bench: { type: "boolean" },
		wait: { type: "string", default: "60" },
		original: { type: "string", default: ORIGINAL },
		port: { type: "string" },
		home: { type: "string" },
		dist: { type: "string" },
		help: { type: "boolean" },
	},
});

const say = (line) => console.log(line);
const rounds = options.rounds && Number(options.rounds);
const firstLines = (err) => err.message.split("\n").slice(0, 2).join(" ");

function selectedPhases() {
	if (!options.only) return phases;
	const wanted = new Set(options.only.split(",").map((name) => name.trim()));
	const known = new Set(phases.flatMap((phase) => [phase.name, ...phase.checks.map((check) => check.name)]));
	const unknown = [...wanted].filter((name) => !known.has(name));
	if (unknown.length > 0) throw new Refused(`no check called ${unknown.join(", ")}; see --list`);
	return phases
		.map((phase) => ({ ...phase, checks: phase.checks.filter((check) => wanted.has(phase.name) || wanted.has(check.name)) }))
		.filter((phase) => phase.checks.length > 0);
}

/** One line per check, printed as soon as it's known. Only a pass keeps quiet about what it proves. */
function report(tally, check, status, value) {
	tally[status] += 1;
	say(`${status.padEnd(4)}  ${check.name.padEnd(20)}  ${String(value).replaceAll("\n", " ")}`);
	if (status !== "pass") say(`      ${"".padEnd(20)}  proves: ${check.proves}`);
}

async function runChecks(studio, chosen, build) {
	const out = join(OUT, "pictures");
	mkdirSync(out, { recursive: true });
	const facts = new Facts();
	const tally = { pass: 0, FAIL: 0, skip: 0 };
	const cleanUp = async (when) => {
		const { clean, detail } = await studio.cleanUp();
		if (!clean) tally.FAIL += 1;
		say(`${clean ? "pass" : "FAIL"}  ${`clean after ${when}`.padEnd(20)}  ${detail}`);
	};
	try {
		for (const phase of chosen) {
			const run = { studio, out, facts, starts: Number(options.starts), rounds, pluginSource: build.plugin, tell: (line) => say(`>>    ${line}`) };
			const startedAt = performance.now();
			say(`\n${phase.name}: ${phase.opens}`);
			let blocked;
			await phase.prepare?.(run).catch((err) => (blocked = `the playtest didn't start: ${firstLines(err)}`));
			for (const check of phase.checks) {
				if (blocked) {
					report(tally, check, "FAIL", blocked);
					continue;
				}
				try {
					const { ok, value, skip } = await check.run(run);
					report(tally, check, skip ? "skip" : ok ? "pass" : "FAIL", skip ?? value);
				} catch (err) {
					report(tally, check, "FAIL", firstLines(err));
				}
			}
			if (studio.mayBeRunning) await cleanUp(phase.name);
			say(`      ${phase.name} took ${((performance.now() - startedAt) / 1000).toFixed(1)} s`);
			if (studio.mayBeRunning) break;
		}
	} finally {
		say("");
		await cleanUp("the run");
	}
	if (options.record) say(`recorded ${facts.save(options.record, await studio.probe("version"))} facts in ${options.record}`);
	say(`\n${tally.pass} passed, ${tally.FAIL} failed, ${tally.skip} skipped`);
	return tally.FAIL === 0;
}

/** Connects to the fixture, does the job, and ends any playtest however the job went. */
async function withStudio(build, job) {
	const studio = new Studio(build);
	const interrupted = () => {
		say("\ninterrupted: ending the playtest");
		void studio.cleanUp().then(({ clean, detail }) => {
			say(`${clean ? "pass" : "FAIL"}  clean  ${detail}`);
			process.exit(130);
		});
	};
	process.once("SIGINT", interrupted);
	try {
		const name = await studio.connect(Number(options.wait) * 1000, () => say(`>>    Open ${FIXTURE_FILE} in Studio, with the plugin from --prepare installed.`));
		say(`connected to "${name}" through ${build.label} (${build.builtFrom})`);
		return await job(studio);
	} finally {
		process.off("SIGINT", interrupted);
		await studio.close();
	}
}

function chosenBuild(label) {
	if (options.port) {
		return {
			label: "your server",
			builtFrom: `port ${options.port}`,
			port: Number(options.port),
			home: options.home,
			dist: options.dist ?? join(REPO, "server", "dist"),
			plugin: join(REPO, "src", "plugin"),
		};
	}
	const build = preparedBuild(label);
	if (!build) throw new Refused(`there's no prepared build of ${label === "this" ? "this repo" : "the original"}; run --prepare first`);
	return build;
}

async function main() {
	if (options.help) return say(USAGE);
	if (options.list) {
		for (const phase of phases) {
			say(`${phase.name}: ${phase.opens}`);
			for (const check of phase.checks) say(`  ${check.name.padEnd(20)}  ${check.proves}`);
		}
		return;
	}
	if (options.prepare) {
		const plugins = prepare(options.original);
		say(`Built from this repo as it is now:\n  place    ${FIXTURE_FILE}`);
		for (const plugin of plugins) say(`  plugin   ${plugin}`);
		say("Copy the plugins into Studio's Plugins folder, open the place, then run this again without --prepare.");
		say("They sleep in every other place. Delete them from the Plugins folder when you're done.");
		return;
	}
	if (options.bench) {
		const builds = options.port ? [chosenBuild()] : [chosenBuild("original"), chosenBuild("this")];
		const together = (left, studios) =>
			left.length === 0 ? bench(studios, say, rounds) : withStudio(left[0], (studio) => together(left.slice(1), [...studios, [left[0].label, studio]]));
		bench.print(await together(builds, []), say);
		return;
	}
	const chosen = selectedPhases();
	const build = chosenBuild("this");
	const passed = await withStudio(build, async (studio) => {
		if (options["allow-capture"]) say(`screenshots allowed: ${await studio.probe("ask_capture", { timeoutSeconds: 60 })}`);
		return runChecks(studio, chosen, build);
	});
	if (!passed) process.exitCode = 1;
}

await main().catch((err) => {
	console.error(err instanceof Refused ? `refused: ${err.message}` : err);
	process.exitCode = 2;
});
