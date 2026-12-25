#!/usr/bin/env node
// Checks what only a real Studio can answer: `mise run live`. It builds, opens a Studio window of its own, and leaves nothing behind.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Bridge } from "./bridge.mjs";
import { FIXTURE_FILE, ORIGINAL, OUT, REPO, prepare, preparedBuild } from "./build.mjs";
import { phases, pluginsFor, studioWindows } from "./checks.mjs";
import { compare, upfront } from "./compare.mjs";
import { FACTS_FILE, Facts } from "./facts.mjs";
import { FixtureWindow, untilPutBack } from "./fixture-window.mjs";
import { putAway } from "./guard.mjs";
import { Refused, Studio } from "./studio.mjs";
import { Summary, estimate, spoken } from "./summary.mjs";
import { Trace } from "./trace.mjs";

const TRACE_FILE = join(OUT, "trace.log");
const CLOSED = "the fixture's Studio window closed";
/** Elsewhere the person installs the plugins and opens the place. */
const OPENS_STUDIO = process.platform === "win32";

const USAGE = `mise run live -- [options]
Builds, opens the fixture in a Studio window of its own beside any others, runs the checks and leaves nothing behind,
Ctrl+C or a killed run included. On a Mac it says what to install and open instead.
  --list            every check, what it proves and what each phase opens
  --only a,b        these checks or phases (${phases.map((phase) => phase.name).join(", ")})
  --all             also the slow, rare ones: ${phases.filter((phase) => phase.onRequest).map((phase) => phase.name).join(", ")}; and the most rounds of the
                    others. One asks you to press Play, and one ends the fixture's Studio and opens it again
  --starts N        solo starts in boot-order (5)
  --rounds N        calls of each job in --compare (40), and plain rounds in settle-in-test (100, 500 with --all)
  --allow-capture   ask Studio for screenshot permission first; someone has to click Allow
  --record FILE     save the facts checks' answers, with the Studio version, over the ones in FILE
                    (${FACTS_FILE} is what the offline tests read)
  --keep            leave the window open; the next run uses it again if the build is the same
  --trace [FILE]    write down every message between Studio and the server (${TRACE_FILE})
  --prepare         only build, the agent benchmark's place too, and say what to install; needs no Studio
  --compare         time the same jobs on this repo, the original and Roblox's own server instead, which needs "Enable
                    Studio as MCP server" on in Studio's Assistant
  --no-roblox       only this repo against the original, to see whether a change made anything worse
  --playtests N     samples of each playtest job in --compare (20)
  --upfront         only what each of those servers puts in an agent's context before any work; needs no Studio
  --wait N          seconds to wait for the fixture to connect (60)
  --original DIR    the repo to compare with (${ORIGINAL})
  --port, --home, --dist   use a server and a window of your own; nothing is built, opened or closed`;

// parseArgs has no option whose value may be left out.
const args = process.argv.slice(2).map((arg, at, all) => (arg === "--trace" && (all[at + 1] ?? "-").startsWith("-") ? `--trace=${TRACE_FILE}` : arg));

const { values: options } = parseArgs({
	args,
	options: {
		prepare: { type: "boolean" },
		list: { type: "boolean" },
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
		help: { type: "boolean" },
	},
});

const say = (line) => console.log(line);
const seconds = (since) => `${((performance.now() - since) / 1000).toFixed(1)} s`;
const trace = options.trace && new Trace(options.trace);
const rounds = options.rounds && Number(options.rounds);
const starts = Number(options.starts);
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

async function runChecks(studio, chosen, build, bridge, window) {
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
		if (!clean) summary.add("FAIL", `clean after ${when}`, detail);
		say(`${clean ? "pass" : "FAIL"}  ${`clean after ${when}`.padEnd(20)}  ${detail}`);
	};
	try {
		for (const phase of chosen) {
			// A window behind a server of someone's own needn't be a process here, and others may be.
			const windows = options.port ? () => undefined : studioWindows;
			const run = { studio, build, window, trace, studioWindows: windows, out, facts, ...asked, rounds, pluginSource: build.plugin, tap: bridge.tap, killBridge: () => bridge.kill(), tell: (line) => say(`>>    ${line}`) };
			const startedAt = performance.now();
			say(`\n${phase.name}: ${phase.opens}`);
			let blocked;
			await Promise.race([phase.prepare?.(run), lost]).catch((err) => (blocked = `the playtest didn't start: ${firstLines(err)}`));
			for (const check of phase.checks) {
				if (window.isLost) blocked = CLOSED;
				if (blocked) {
					report(summary, check, "FAIL", blocked);
					continue;
				}
				const checkedAt = performance.now();
				try {
					const { ok, value, skip } = await Promise.race([check.run(run), lost]);
					report(summary, check, skip ? "skip" : ok ? "pass" : "FAIL", skip ?? value);
				} catch (err) {
					report(summary, check, "FAIL", firstLines(err));
				}
				summary.time(check.name, (performance.now() - checkedAt) / 1000);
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
async function withStudio(build, job, window, bridge) {
	const studio = new Studio(bridge ? { ...build, port: bridge.port } : build);
	const interrupted = () => {
		say("\ninterrupted: ending the playtest");
		void studio.cleanUp().then(({ clean, detail }) => {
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

/** Does the job in a window that is opened for it, and puts that away however the job ends. */
async function inOwnWindow(labels, job) {
	const window = new FixtureWindow();
	await window.claim();
	window.guard();
	let mayKeep = false;
	try {
		prepare(options.original, labels);
		const startedAt = performance.now();
		say(`${await window.ready(labels, preparedBuild("this").home)}, in ${seconds(startedAt)}`);
		const passed = await job(window);
		mayKeep = options.keep && !window.isLost && !window.isBusy;
		return passed;
	} finally {
		if (mayKeep) window.keep();
		else await putAway(window, preparedBuild("this"), say);
		say(mayKeep ? "the window stays open for the next run" : "closed the window and removed the test plugins");
	}
}

/** The same in the window of whoever runs this. */
async function inTheirWindow(labels, job) {
	if (!options.port) {
		say("Copy into Studio's Plugins folder, unless they are there already:");
		for (const plugin of prepare(options.original, labels)) say(`  ${plugin}`);
	}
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

async function main() {
	if (options.help) return say(USAGE);
	if (options.list) {
		const listed = phases.map((phase) => ({ ...phase, seconds: estimate(phase, { starts, all: options.all, wants: () => true }) }));
		const usual = listed.filter((phase) => options.all || !phase.onRequest).reduce((total, { seconds }) => total + seconds, 0);
		say(`about ${spoken(usual)} for a run${options.all ? " with --all" : ", without the phases marked --all"}\n`);
		for (const phase of listed) {
			say(`${phase.name}: ${phase.opens}; about ${spoken(phase.seconds)}${phase.onRequest ? " (--all)" : ""}`);
			for (const check of phase.checks) say(`  ${check.name.padEnd(20)}  ${check.proves}`);
		}
		return;
	}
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
		await inWindow(["original", "this"], (window) => compare(options, window));
		return;
	}
	const chosen = selectedPhases();
	const passed = await inWindow(pluginsFor(chosen), async (window) => {
		const usual = chosen.filter((phase) => !phase.byOriginal);
		const passed = usual.length === 0 || await checkThrough(chosenBuild("this"), usual, window);
		const apart = chosen.filter((phase) => phase.byOriginal);
		if (apart.length === 0 || window.isLost) return passed;
		const original = chosenBuild("original");
		return await withStudio(original, (studio) => runChecks(studio, apart, original, {}, window), window) && passed;
	});
	if (trace) say(`every message is in ${trace.path}`);
	if (!passed) process.exitCode = 1;
}

async function checkThrough(build, chosen, window) {
	const bridge = await Bridge.open(build, trace);
	return withStudio(build, async (studio) => {
		if (options["allow-capture"]) say(`screenshots allowed: ${await studio.probe("ask_capture", { timeoutSeconds: 60 })}`);
		return runChecks(studio, chosen, build, bridge, window);
	}, window, bridge);
}

await main().catch((err) => {
	console.error(err instanceof Refused ? `refused: ${err.message}` : err);
	process.exitCode = 2;
});
