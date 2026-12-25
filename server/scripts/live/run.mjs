#!/usr/bin/env node
// Checks what only a real Studio can answer: `mise run live`. It builds, opens Studio windows of its own, and leaves nothing behind.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Bridge } from "./bridge.mjs";
import { MOST_WINDOWS, ORIGINAL, OUT, REPO, compileServer, fixtureFile, prepare, preparedBuild } from "./build.mjs";
import { phases, pluginsFor, studioWindows } from "./checks.mjs";
import { clearAway, compare, upfront } from "./compare.mjs";
import { FACTS_FILE, Facts } from "./facts.mjs";
import { SignedOutError } from "../../dist/studio/arrival.js";
import { CLOSED, FixtureWindow, FixtureWindows, untilPutBack } from "./fixture-window.mjs";
import { putAway } from "./guard.mjs";
import { Passes, installedStudio, readNow } from "./passes.mjs";
import { CodeMode } from "./products.mjs";
import { Refused, Studio } from "./studio.mjs";
import { Summary, estimate, spoken } from "./summary.mjs";
import { Trace } from "./trace.mjs";
import { Work, lasting, windowsFor } from "./work.mjs";

const TRACE_FILE = join(OUT, "trace.log");
/** Of this worktree alone, as all of .local is. */
const PASSES_FILE = join(OUT, "passes.json");
/** Elsewhere the person installs the plugins and opens the place. */
const OPENS_STUDIO = process.platform === "win32";

const USAGE = `mise run live -- [options]
Builds, opens the fixture in up to ${MOST_WINDOWS} Studio windows of its own beside any others, runs the checks and leaves nothing
behind, Ctrl+C or a killed run included. On a Mac it says what to install and open instead.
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
  --windows N       share the phases out over N windows; otherwise as many as save time and there is memory for
  --keep            leave the windows open; the next run uses them again if the build is the same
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
		windows: { type: "string" },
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

const print = (line) => console.log(line);
const say = print;
const seconds = (since) => `${((performance.now() - since) / 1000).toFixed(1)} s`;
const trace = options.trace && new Trace(options.trace);
const rounds = options.rounds && Number(options.rounds);
const starts = Number(options.starts);
/** A pass of another size than usual proves something else. */
const remembers = !rounds && options.starts === "5" && (!options.port || Boolean(options.passes));
const firstLines = (err) => err.message.split("\n").slice(0, 2).join(" ");

/** What the length of a check depends on: how the run was asked for, and which checks are in it. */
const askedOf = (chosen) => ({ starts, all: options.all, wants: (name) => chosen.some((phase) => phase.checks.some((check) => check.name === name)) });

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
function report(say, summary, check, status, value) {
	summary.add(status, check.name, value);
	say(`${status.padEnd(4)}  ${check.name.padEnd(20)}  ${String(value).replaceAll("\n", " ")}`);
	if (status !== "pass") say(`      ${"".padEnd(20)}  proves: ${check.proves}`);
}

/** What the windows of one run share. */
class Session {
	summary = new Summary();
	facts = new Facts();
	pictures = join(OUT, "pictures");
	startedAt = performance.now();

	constructor(chosen, windows) {
		mkdirSync(this.pictures, { recursive: true });
		this.asked = askedOf(chosen);
		this.expected = new Map(chosen.map((phase) => [phase, estimate(phase, this.asked)]));
		const secondsOf = (phase) => this.expected.get(phase);
		this.work = new Work(chosen, secondsOf);
		this.isShared = windows > 1;
		const checks = `${count(chosen)} checks`;
		say(`${this.isShared ? `${checks} in ${windows} windows` : checks}, about ${spoken(lasting(chosen, secondsOf, windows))}`);
	}

	/** Says how it went, and gives whether all of it passed. */
	end() {
		// Every window that could have run them is gone or stuck.
		for (const check of this.work.left.flatMap((phase) => phase.checks)) report(say, this.summary, check, "FAIL", "no window was left to run it");
		if (options.record) say(`recorded ${this.facts.save(options.record, this.version)} facts in ${options.record}`);
		this.summary.print(say, this.pictures, (performance.now() - this.startedAt) / 1000);
		return this.summary.failed === 0;
	}
}

/** Runs phases in one window for as long as there are any. */
async function runPhases({ summary, facts, asked, expected, work, isShared, pictures }, studio, build, bridge, window, passes) {
	const lines = [];
	// Several windows would mix their lines, so each prints a phase as a whole.
	const say = isShared ? (line) => lines.push(line) : print;
	const flush = () => lines.length > 0 && print(lines.splice(0).join("\n"));
	const here = isShared ? ` in window ${window.number}` : "";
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
		for (let phase; !window.isLost && (phase = work.take()); work.done(phase)) {
			// A window behind a server of someone's own needn't be a process here, and others may be.
			const listed = options.port ? async () => undefined : studioWindows;
			const own = { studio, build, window, trace, studioWindows: listed, out: pictures, facts, ...asked, rounds, pluginSource: build.plugin, tap: bridge.tap, tell: (line) => print(`>>    ${line}`) };
			const run = passes?.share(own) ?? own;
			const startedAt = performance.now();
			say(`\n${phase.name}${here}: ${phase.opens}`);
			let blocked;
			await Promise.race([phase.prepare?.(run), lost]).catch((err) => (blocked = `the phase didn't start: ${firstLines(err)}`));
			passes?.prepared();
			for (const check of phase.checks) {
				if (window.isLost) blocked = CLOSED;
				if (blocked) {
					report(say, summary, check, "FAIL", blocked);
					continue;
				}
				passes?.begin(check);
				const checkedAt = performance.now();
				const [status, value] = await Promise.race([check.run(run), lost]).then(
					({ ok, value, skip }) => [skip ? "skip" : ok ? "pass" : "FAIL", skip ?? value],
					(err) => ["FAIL", firstLines(err)],
				);
				const took = (performance.now() - checkedAt) / 1000;
				passes?.end(check, status === "pass");
				summary.time(check.name, took);
				report(say, summary, check, status, value);
			}
			if (studio.mayBeRunning) await cleanUp(phase.name);
			const took = (performance.now() - startedAt) / 1000;
			summary.phase(phase.name, took, expected.get(phase));
			say(`      ${phase.name} took ${took.toFixed(1)} s`);
			flush();
			// What is left goes to the others, and a phase that must run alone stays taken: its test may still run.
			if (studio.mayBeRunning && !window.isLost) break;
		}
	} finally {
		say("");
		await cleanUp(`the run${here}`);
		flush();
	}
}

/** Connects to the fixture, does the job unless the window isn't `isNeeded` after all, and ends any playtest however that went. */
async function withStudio(build, job, window, { bridge, isNeeded, where = "", studio = new Studio(bridge ? { ...build, port: bridge.port } : build), cleanUp = () => studio.cleanUp() } = {}) {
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
		const withinMs = Number(options.wait) * 1000;
		const name = window.isOwn
			? await window.arrive(() => studio.connect(Infinity), { withinMs, say, isNeeded })
			: await studio.connect(withinMs, () => say(`>>    Open ${window.file} in Studio, with the plugins installed.`));
		if (name === undefined) return undefined;
		await untilPutBack(build.home);
		say(`connected${where} to "${name}" through ${build.label} (${build.builtFrom}) after ${seconds(askedAt)}`);
		const done = await job(studio);
		// Else the window has to be opened once more for it.
		await untilPutBack(build.home);
		return done;
	} finally {
		process.off("SIGINT", interrupted);
		await studio.close();
		await bridge?.close();
	}
}

/** Does the job in windows that are opened for it, and puts those away. `choose` says once it's built which plugins and how many windows are needed after all. */
async function inOwnWindows(labels, job, choose = () => ({ labels, windows: 1 })) {
	const windows = new FixtureWindows();
	await windows.claim();
	windows.guard();
	let mayKeep = false;
	try {
		prepare(options.original, labels);
		const needed = choose();
		if (needed.windows === 0) return true;
		const found = await windows.ready(needed.labels, needed.windows);
		if (found) say(found);
		const passed = await job(windows.all.slice(0, needed.windows));
		mayKeep = options.keep && !windows.all.some(({ isLost, isBusy }) => isLost || isBusy);
		return passed;
	} finally {
		if (windows.all.length === 0) windows.release();
		else {
			const isOne = windows.all.filter(({ opened }) => opened).length <= 1;
			const those = isOne ? "the window" : "the windows";
			if (mayKeep) windows.keep();
			else await putAway(windows, say);
			say(mayKeep ? `${those} ${isOne ? "stays" : "stay"} open for the next run` : `closed ${those} and removed the test plugins`);
		}
	}
}

/** The same in the window of whoever runs this. */
async function inTheirWindow(labels, job, choose = () => ({ windows: 1 })) {
	const plugins = options.port ? [] : prepare(options.original, labels);
	if (choose().windows === 0) return true;
	if (plugins.length > 0) say(["Copy into Studio's Plugins folder, unless they are there already:", ...plugins].join("\n  "));
	return job([new FixtureWindow()]);
}

function chosenBuild(label, window) {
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
	return preparedBuild(label, window);
}

function openPasses(dist) {
	return new Passes(options.passes ?? PASSES_FILE, readNow({ dist, findStudio: options.port ? () => "a window of your own" : installedStudio }));
}

const count = (some) => some.flatMap((phase) => phase.checks).length;

function list() {
	const candidates = selectedPhases();
	const { why, phases: due } = remembers ? openPasses(options.port ? chosenBuild().dist : compileServer(REPO, join(OUT, "listed"))).choose(candidates) : { why: new Map(), phases: candidates };
	const run = askedOf(due);
	const [now, whole] = [due, candidates].map((some) => {
		const secondsOf = (phase) => estimate(phase, run);
		return spoken(lasting(some, secondsOf, windowsFor(some, secondsOf, options)));
	});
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
		say(`Built from this repo as it is now:\n  place    ${fixtureFile()}`);
		for (const plugin of plugins) say(`  plugin   ${plugin}`);
		say("They sleep in every other place, and your own Tart can stay installed. Delete them from Studio's Plugins folder when you're done.");
		return;
	}
	if (options.upfront) return upfront(options.original);
	const inWindows = OPENS_STUDIO && !options.port ? inOwnWindows : inTheirWindow;
	if (options.compare) {
		await inWindows(["original", "this"], ([window]) => {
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
		const run = askedOf(chosen);
		const windows = windowsFor(chosen.filter((phase) => !phase.byOriginal), (phase) => estimate(phase, run), options);
		return { labels: pluginsFor(chosen), windows: windows || Math.min(chosen.length, 1) };
	};
	const passed = await inWindows(pluginsFor(candidates), async (windows) => {
		const usual = chosen.filter((phase) => !phase.byOriginal);
		const passed = usual.length === 0 || await checkThrough(usual, windows, passes);
		const apart = chosen.filter((phase) => phase.byOriginal);
		if (apart.length === 0 || windows[0].isLost) return passed;
		return await checkByOriginal(apart, windows[0]) && passed;
	}, choose);
	if (trace) say(`every message is in ${trace.path}`);
	if (!passed) process.exitCode = 1;
}

async function checkThrough(chosen, windows, passes) {
	passes?.watch(chosen.flatMap((phase) => phase.checks));
	const session = new Session(chosen, windows.length);
	let isSignedOut = false;
	const isNeeded = () => !isSignedOut && Boolean(session.work.next);
	const inOne = async (window) => {
		const build = chosenBuild("this", window.number);
		const heard = passes?.inWindow();
		const where = session.isShared ? ` in window ${window.number}` : "";
		const add = (who, ...message) => {
			trace?.add(session.isShared ? `${window.number}${who}` : who, ...message);
			heard?.add(who, ...message);
		};
		const bridge = await Bridge.open(build, { add });
		return withStudio(build, async (studio) => {
			heard?.connected();
			if (options["allow-capture"] && window === windows[0]) say(`screenshots allowed: ${await studio.probe("ask_capture", { timeoutSeconds: 60 })}`);
			await runPhases(session, studio, build, bridge, window, heard);
			session.version ??= options.record && await studio.probe("version").catch(() => undefined);
			return true;
		}, window, { bridge, where, isNeeded }).catch((err) => {
			isSignedOut ||= err.cause instanceof SignedOutError;
			throw err;
		});
	};
	// The others finish what one that never connected can't do.
	const ended = await Promise.allSettled(windows.map(inOne));
	const passed = ended.some(({ value }) => value) && session.end();
	const failed = ended.find(({ reason }) => reason);
	if (failed) throw failed.reason;
	return passed;
}

async function checkByOriginal(chosen, window) {
	const session = new Session(chosen, 1);
	const build = chosenBuild("original");
	await withStudio(build, (studio) => runPhases(session, studio, build, {}, window), window);
	return session.end();
}

await main().catch((err) => {
	console.error(err instanceof Refused ? `refused: ${err.message}` : err);
	process.exitCode = 2;
});
