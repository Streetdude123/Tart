#!/usr/bin/env node
// Checks what only a real Studio can answer: `mise run live`. It builds, opens a Studio window of its own, and leaves nothing behind.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Bridge } from "./bridge.mjs";
import { FIXTURE_FILE, ORIGINAL, OUT, REPO, compileServer, prepare, preparedBuild } from "./build.mjs";
import { phases, pluginsFor, studioWindows } from "./checks.mjs";
import { clearAway, compare, upfront } from "./compare.mjs";
import { FACTS_FILE, Facts } from "./facts.mjs";
import { FixtureWindow, untilPutBack } from "./fixture-window.mjs";
import { putAway } from "./guard.mjs";
import { Passes, installedStudio, readNow } from "./passes.mjs";
import { CodeMode } from "./products.mjs";
import { Refused, Studio } from "./studio.mjs";
import { Summary, estimate, spoken } from "./summary.mjs";
import { Trace } from "./trace.mjs";

const TRACE_FILE = join(OUT, "trace.log");
/** Of this worktree alone, as all of .local is. */
const PASSES_FILE = join(OUT, "passes.json");
const CLOSED = "the fixture's Studio window closed";
/** Elsewhere the person installs the plugins and opens the place. */
const OPENS_STUDIO = process.platform === "win32";

const USAGE = `mise run live -- [options]
Builds, opens the fixture in a Studio window of its own beside any others, runs the checks and leaves nothing behind,
Ctrl+C or a killed run included. On a Mac it says what to install and open instead.
A check is left out while its last pass here holds: neither Studio's version nor anything the check uses has changed since.
  --list            every check, what it proves, what each phase opens, and which would run now and why
  --full            leave none out for having passed: before a release, with --all for the slow, rare ones too
  --only a,b        these checks or phases, whether their last pass holds or not (${phases.map((phase) => phase.name).join(", ")})
  --all             also the slow, rare ones: ${phases.filter((phase) => phase.onRequest).map((phase) => phase.name).join(", ")}; and the most rounds of the
                    others. One asks you to press Play, and one ends the fixture's Studio and opens it again
  --starts N        solo starts in boot-order (5)
  --rounds N        calls of each job in --compare (40), and plain rounds in settle-in-test (100, 500 with --all)
  --allow-capture   ask Studio for screenshot permission first; someone has to click Allow
  --record FILE     save the facts checks' answers, with the Studio version, over the ones in FILE
                    (${FACTS_FILE} is what the offline tests read)
  --keep            leave the window open; the next run uses it again if the build is the same
  --trace [FILE]    write down every message between Studio and the server, but not in --compare (${TRACE_FILE})
  --prepare         only build, the agent benchmark's place too, and say what to install; needs no Studio
  --compare         time the same jobs on this repo, the original and Roblox's own server instead, which needs "Enable
                    Studio as MCP server" on in Studio's Assistant
  --no-roblox       with --compare: only this repo against the original, to see whether a change made anything worse
  --playtests N     samples of each playtest job in --compare (20)
  --upfront         only what each of those servers puts in an agent's context before any work; needs no Studio
  --wait N          seconds to wait for the fixture to connect (60)
  --original DIR    the repo to compare with (${ORIGINAL})
  --port, --home, --dist   use a window of your own: the server is started here, on that port, with that home folder and
                    build, so none may be running there; nothing is built, opened or closed
  --passes FILE     with --port: remember passes in FILE, which is otherwise not done`;

// parseArgs has no option whose value may be left out.
const args = process.argv.slice(2).map((arg, at, all) => (arg === "--trace" && (all[at + 1] ?? "-").startsWith("-") ? `--trace=${TRACE_FILE}` : arg));

const { values: options } = parseArgs({
	args,
	options: {
		prepare: { type: "boolean" },
		list: { type: "boolean" },
		full: { type: "boolean" },
		only: { type: "string" },
		all: { type: "boolean", default: false },
		starts: { type: "string", default: "5" },
		rounds: { type: "string" },
		"allow-capture": { type: "boolean" },
		record: { type: "string" },
		keep: { type: "boolean" },
		trace: { type: "string" },
		compare: { type: "boolean" },
		"no-roblox": { type: "boolean" },
		playtests: { type: "string", default: "20" },
		upfront: { type: "boolean" },
		wait: { type: "string", default: "60" },
		original: { type: "string", default: ORIGINAL },
		port: { type: "string" },
		home: { type: "string" },
		dist: { type: "string" },
		passes: { type: "string" },
		help: { type: "boolean" },
	},
});

const say = (line) => console.log(line);
const seconds = (since) => `${((performance.now() - since) / 1000).toFixed(1)} s`;
const trace = options.trace && new Trace(options.trace);
const rounds = options.rounds && Number(options.rounds);
const starts = Number(options.starts);
/** A pass of another size than usual proves something else. */
const remembers = !rounds && options.starts === "5" && (!options.port || Boolean(options.passes));
const firstLines = (err) => err.message.split("\n").slice(0, 2).join(" ");

function selectedPhases() {
	if (!options.only) return phases.filter((phase) => options.all || !phase.onRequest);
	const wanted = new Set(options.only.split(",").map((name) => name.trim()));
	const known = new Set(phases.flatMap((phase) => [phase.name, ...phase.checks.map((check) => check.name)]));
	const unknown = [...wanted].filter((name) => !known.has(name));
	if (unknown.length > 0) throw new Refused(`no check called ${unknown.join(", ")}; see --list`);
	return phases
		.map((phase) => ({ ...phase, checks: phase.checks.filter((check) => wanted.has(phase.name) || wanted.has(check.name)) }))
		.filter((phase) => phase.checks.length > 0);
}

/** One line per check, printed as soon as it's known. Only a pass keeps quiet about what it proves. */
function report(summary, check, status, value) {
	summary.add(status, check.name, value);
	say(`${status.padEnd(4)}  ${check.name.padEnd(20)}  ${String(value).replaceAll("\n", " ")}`);
	if (status !== "pass") say(`      ${"".padEnd(20)}  proves: ${check.proves}`);
}

async function runChecks(studio, chosen, build, bridge, window, passes) {
	const out = join(OUT, "pictures");
	mkdirSync(out, { recursive: true });
	const facts = new Facts();
	const summary = new Summary();
	const wants = (name) => chosen.some((phase) => phase.checks.some((check) => check.name === name));
	const asked = { starts, all: options.all, wants };
	const expected = new Map(chosen.map((phase) => [phase, estimate(phase, asked)]));
	const expectedInAll = [...expected.values()].reduce((total, each) => total + each, 0);
	say(`${chosen.flatMap((phase) => phase.checks).length} checks, about ${spoken(expectedInAll)}`);
	const lost = window.lost.then(() => {
		throw new Error(CLOSED);
	});
	lost.catch(() => {});
	const cleanUp = async (when) => {
		if (window.isLost) return;
		const { clean, detail } = await studio.cleanUp();
		window.isBusy = !clean;
		if (!clean) {
			summary.add("FAIL", `clean after ${when}`, detail);
			passes?.forget();
		}
		say(`${clean ? "pass" : "FAIL"}  ${`clean after ${when}`.padEnd(20)}  ${detail}`);
	};
	if (passes) studio.stops = passes.share(studio.stops);
	try {
		for (const phase of chosen) {
			// A window behind a server of someone's own needn't be a process here, and others may be.
			const windows = options.port ? () => undefined : studioWindows;
			const own = { studio, build, window, trace, studioWindows: windows, out, facts, ...asked, rounds, pluginSource: build.plugin, tap: bridge.tap, tell: (line) => say(`>>    ${line}`) };
			const run = passes?.share(own) ?? own;
			const startedAt = performance.now();
			say(`\n${phase.name}: ${phase.opens}`);
			let blocked;
			await passes?.begin();
			await Promise.race([phase.prepare?.(run), lost]).catch((err) => (blocked = `the playtest didn't start: ${firstLines(err)}`));
			await passes?.prepared();
			for (const check of phase.checks) {
				if (window.isLost) blocked = CLOSED;
				if (blocked) {
					report(summary, check, "FAIL", blocked);
					continue;
				}
				await passes?.begin(check);
				const checkedAt = performance.now();
				const [status, value] = await Promise.race([check.run(run), lost]).then(
					({ ok, value, skip }) => [skip ? "skip" : ok ? "pass" : "FAIL", skip ?? value],
					(err) => ["FAIL", firstLines(err)],
				);
				const took = (performance.now() - checkedAt) / 1000;
				await passes?.end(check, status === "pass");
				summary.time(check.name, took);
				report(summary, check, status, value);
			}
			if (studio.mayBeRunning) await cleanUp(phase.name);
			summary.phase(phase.name, (performance.now() - startedAt) / 1000, expected.get(phase));
			say(`      ${phase.name} took ${((performance.now() - startedAt) / 1000).toFixed(1)} s`);
			if (studio.mayBeRunning && !window.isLost) break;
		}
	} finally {
		say("");
		await cleanUp("the run");
	}
	if (options.record) say(`recorded ${facts.save(options.record, await studio.probe("version"))} facts in ${options.record}`);
	summary.print(say, out);
	return summary.failed === 0;
}

/** Connects to the fixture, does the job, and ends any playtest however the job went. */
async function withStudio(build, job, window, { bridge, studio = new Studio(bridge ? { ...build, port: bridge.port } : build), cleanUp = () => studio.cleanUp() } = {}) {
	const interrupted = () => {
		say("\ninterrupted: ending the playtest");
		void cleanUp().then(({ clean, detail }) => {
			say(`${clean ? "pass" : "FAIL"}  clean  ${detail}`);
			process.exit(130);
		});
	};
	// In a window of the run's own the guard sees to it.
	if (!window.isOwn) process.once("SIGINT", interrupted);
	try {
		const askedAt = performance.now();
		const connected = studio.connect(Number(options.wait) * 1000, () => window.isOwn || say(`>>    Open ${FIXTURE_FILE} in Studio, with the plugins installed.`));
		const name = await Promise.race([connected, window.lost.then(() => Promise.reject(new Refused(CLOSED)))]);
		await untilPutBack(build.home);
		say(`connected to "${name}" through ${build.label} (${build.builtFrom}) after ${seconds(askedAt)}`);
		return await job(studio);
	} finally {
		process.off("SIGINT", interrupted);
		await studio.close();
		await bridge?.close();
	}
}

/** Does the job in a window that is opened for it, and puts that away however the job ends. `choose` says once it's built which plugins it needs after all. */
async function inOwnWindow(labels, job, choose = () => labels) {
	const window = new FixtureWindow();
	await window.claim();
	window.guard();
	let [mayKeep, isNeeded] = [false, true];
	try {
		prepare(options.original, labels);
		const needed = choose();
		isNeeded = needed.length > 0;
		if (!isNeeded) return true;
		const startedAt = performance.now();
		say(`${await window.ready(needed, preparedBuild("this").home)}, in ${seconds(startedAt)}`);
		const passed = await job(window);
		mayKeep = options.keep && !window.isLost && !window.isBusy;
		return passed;
	} finally {
		if (!isNeeded) window.release();
		else if (mayKeep) window.keep();
		else await putAway(window, preparedBuild("this"), say);
		if (isNeeded) say(mayKeep ? "the window stays open for the next run" : "closed the window and removed the test plugins");
	}
}

/** The same in the window of whoever runs this. */
async function inTheirWindow(labels, job, choose = () => labels) {
	const plugins = options.port ? [] : prepare(options.original, labels);
	if (choose().length === 0) return true;
	if (plugins.length > 0) say(["Copy into Studio's Plugins folder, unless they are there already:", ...plugins].join("\n  "));
	return job(new FixtureWindow());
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
	return build;
}

function openPasses(dist) {
	return new Passes(options.passes ?? PASSES_FILE, readNow({ dist, findStudio: options.port ? () => "a window of your own" : installedStudio }));
}

const count = (some) => some.flatMap((phase) => phase.checks).length;

function list() {
	const candidates = selectedPhases();
	const { why, phases: due } = remembers ? openPasses(options.port ? chosenBuild().dist : compileServer(REPO, join(OUT, "listed"))).choose(candidates) : { why: new Map(), phases: candidates };
	const run = { starts, all: options.all, wants: (name) => due.some((phase) => phase.checks.some((check) => check.name === name)) };
	const [now, whole] = [due, candidates].map((some) => spoken(some.reduce((total, phase) => total + estimate(phase, run), 0)));
	say(`${count(due)} of ${count(candidates)} checks would run now, about ${now}; --full takes about ${whole}\n`);
	for (const phase of phases) {
		say(`${phase.name}: ${phase.opens}; about ${spoken(estimate(phase, { ...run, wants: () => true }))}${phase.onRequest ? " (--all)" : ""}`);
		for (const check of phase.checks) say(`  ${(run.wants(check.name) ? "runs" : "").padEnd(4)}  ${check.name.padEnd(20)}  ${check.proves}${why.has(check.name) ? ` [${why.get(check.name)}]` : ""}`);
	}
}

async function main() {
	if (options.help) return say(USAGE);
	if (options.list) return list();
	if (options.prepare) {
		const plugins = prepare(options.original);
		say(`Built from this repo as it is now:\n  place    ${FIXTURE_FILE}`);
		for (const plugin of plugins) say(`  plugin   ${plugin}`);
		say("They sleep in every other place, and your own Tart can stay installed. Delete them from Studio's Plugins folder when you're done.");
		return;
	}
	if (options.upfront) return upfront(options.original);
	const inWindow = OPENS_STUDIO && !options.port ? inOwnWindow : inTheirWindow;
	if (options.compare) {
		await inWindow(["original", "this"], (window) => {
			const build = preparedBuild("this");
			const tart = new CodeMode(build);
			return withStudio(build, () => compare(tart, options, window), window, { studio: tart, cleanUp: () => clearAway(tart) });
		});
		return;
	}
	const candidates = selectedPhases();
	let [chosen, passes] = [candidates];
	const choose = () => {
		if (remembers) passes = openPasses(chosenBuild("this").dist);
		if (passes && !options.full && !options.only && !options.record) chosen = passes.choose(candidates).phases;
		const left = count(candidates) - count(chosen);
		if (left > 0) say(`left out ${left} of ${count(candidates)} checks: Studio and all they use are as when they last passed here (--full does them too, --list says which)`);
		return count(chosen) > 0 ? pluginsFor(chosen) : [];
	};
	const passed = await inWindow(pluginsFor(candidates), async (window) => {
		const usual = chosen.filter((phase) => !phase.byOriginal);
		const passed = usual.length === 0 || await checkThrough(chosenBuild("this"), usual, window, passes);
		const apart = chosen.filter((phase) => phase.byOriginal);
		if (apart.length === 0 || window.isLost) return passed;
		const original = chosenBuild("original");
		return await withStudio(original, (studio) => runChecks(studio, apart, original, {}, window), window) && passed;
	}, choose);
	if (trace) say(`every message is in ${trace.path}`);
	if (!passed) process.exitCode = 1;
}

async function checkThrough(build, chosen, window, passes) {
	await passes?.watch(chosen.flatMap((phase) => phase.checks));
	const heard = { add: (...message) => [trace, passes].forEach((each) => each?.add(...message)) };
	const bridge = await Bridge.open(build, heard);
	return withStudio(build, async (studio) => {
		await passes?.connected();
		if (options["allow-capture"]) say(`screenshots allowed: ${await studio.probe("ask_capture", { timeoutSeconds: 60 })}`);
		return runChecks(studio, chosen, build, bridge, window, passes);
	}, window, { bridge }).finally(() => passes?.close());
}

await main().catch((err) => {
	console.error(err instanceof Refused ? `refused: ${err.message}` : err);
	process.exitCode = 2;
});
