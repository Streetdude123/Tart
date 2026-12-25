// The tests that what changed can break: `mise run quick`, `mise run quick --all`, `mise run quick <text>`.
import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join, posix } from "node:path";
import { run } from "node:test";
import { spec } from "node:test/reporters";
import { pathToFileURL } from "node:url";
import { PRELOAD, Ran } from "./ran.mjs";
import { REPO, Uses, isTest, listed, trackedFiles } from "./uses.mjs";

const TIMEOUT_MS = 120_000;
const SERVER_SOURCE = /^server\/src\/(.*)\.ts$/;
/** With this many test files the processors are busy anyway. */
const MANY = 60;
/** What decides how everything is built and run, which no test names. */
const TOOLING = /(^|\/)(package(-lock)?|tsconfig)\.json$|\.toml$|^server\/scripts\/(quick|ran|uses|temp-folder|prune-dist)\.mjs$/;

const escaped = (text) => text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
const plural = (count, noun) => `${count} ${noun}${count === 1 ? "" : "s"}`;

function changedFiles() {
	const changedSince = (base) => listed("diff", "--name-only", "--no-renames", base);
	const edited = [...changedSince("HEAD"), ...listed("ls-files", "--others", "--exclude-standard")];
	return edited.length > 0 ? { changed: edited, base: "HEAD", since: "the last commit" } : { changed: changedSince("main..."), base: "main...", since: "main" };
}

/** The numbers of the lines that are new, and of those around what was taken out. */
function changedLines(file, base) {
	const hunks = [...execFileSync("git", ["-c", "core.safecrlf=false", "diff", "-U0", base, "--", file], { cwd: REPO, encoding: "utf8" }).matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)];
	return hunks.flatMap(([, from, count = "1"]) => Array.from({ length: Math.max(Number(count), 2 * Number(count === "0")) }, (_, index) => Number(from) + index));
}

/** Which tests to run for `changed`, and why when that's all of them. `unproven` has the server files left to quick tests, and the slow ones those stand in for. */
function affected(uses, tests, changed) {
	const unknown = changed.find((file) => TOOLING.test(file)) ?? changed.find((file) => !tests.some((test) => uses.of(test).distance.has(file)));
	if (unknown) return { run: tests, left: [], unproven: [], why: `no telling what ${unknown} affects, so everything runs` };
	const picked = new Set();
	const using = new Set();
	const unproven = [];
	for (const file of changed) {
		const users = tests.filter((test) => uses.of(test).distance.has(file));
		for (const user of users) using.add(user);
		const away = (test) => uses.of(test).distance.get(file);
		const { slow = [], quick = [] } = Object.groupBy(users, (test) => (uses.of(test).startsPrograms ? "slow" : "quick"));
		for (const test of quick) picked.add(test);
		if (tests.includes(file)) picked.add(file);
		// Loading a module checks nothing it does, so the slow ones are left out only while a quick one is as close to the change.
		const nearest = Math.min(...slow.map(away));
		if (nearest < Math.min(...quick.map(away))) for (const test of slow.filter((test) => away(test) === nearest)) picked.add(test);
		else if (quick.every((test) => away(test) === Infinity)) for (const test of slow) picked.add(test);
		else if (slow.length > 0 && SERVER_SOURCE.test(file) && !isTest(file)) unproven.push({ file, slow });
	}
	return { run: [...picked], left: [...using].filter((test) => !picked.has(test)), unproven };
}

const builtFile = (file) => join(REPO, file.replace(SERVER_SOURCE, "server/dist/$1.js"));
const builtUrl = (file) => pathToFileURL(builtFile(file)).href;

/** Prints failures as they come. A file in which no test ran counts as one itself, which means nothing when it was asked for a name. */
async function runNode(files, { pattern, skipped, ran } = {}) {
	const count = { passed: 0, failed: 0 };
	if (files.length === 0) return count;
	const said = new Map();
	const wholeFiles = new Set(files.map(builtFile));
	const events = run({
		files: files.map(builtFile),
		concurrency: true,
		timeout: TIMEOUT_MS,
		cwd: join(REPO, "server"),
		execArgv: ["--import", "./scripts/temp-folder.mjs", ...(ran ? ["--import", PRELOAD] : []), "--test-force-exit"],
		...(ran && { env: ran.env }),
		...(pattern && { testNamePatterns: pattern }),
		...(skipped && { testSkipPatterns: skipped }),
	});
	async function* failures(source) {
		for await (const event of source) {
			const { type, data } = event;
			if (type === "test:stdout" || type === "test:stderr") said.set(data.file, (said.get(data.file) ?? "") + data.message);
			if (type === "test:pass" && !((pattern || skipped) && wholeFiles.has(data.name)) && data.details.type !== "suite" && !data.skip && !data.todo) count.passed++;
			if (type !== "test:fail") continue;
			if (data.details.type !== "suite") count.failed++;
			if (said.has(data.file)) process.stdout.write(said.get(data.file));
			said.delete(data.file);
			yield event;
		}
	}
	for await (const text of events.compose(failures).compose(new spec())) process.stdout.write(text);
	return count;
}

/** No `specs` means all of them. */
async function runLune(text, specs) {
	const lune = spawn("lune", ["run", "tests/run", text, ...specs], { cwd: REPO, stdio: ["ignore", "pipe", "inherit"] });
	let output = "";
	lune.stdout.on("data", (chunk) => (output += chunk));
	const code = await new Promise((resolve, reject) => lune.once("error", reject).once("close", resolve));
	const [summary, passed, failed] = /^(\d+) passed, (\d+) failed\s*$/m.exec(output) ?? [];
	if (code !== 0 && !(Number(passed) === 0 && Number(failed) === 0)) process.stdout.write(output.replace(summary, ""));
	return { passed: Number(passed ?? 0), failed: Number(failed ?? 0) || (summary ? 0 : 1) };
}

const isSpec = (test) => test.endsWith(".luau");
const names = (tests) => tests.map((test) => posix.basename(test)).join(", ");
const specName = (test) => /([^/]+)\.spec\.luau$/.exec(test)[1];

/** A file runs its suites one after another, so one that has several gets a process for each. */
function runApart(test, ran) {
	const { names, hasMore } = uses.suitesOf(test);
	if (names.length < 2) return [];
	const patterns = names.map((name) => new RegExp(`^${escaped(name)}( |$)`));
	return [...patterns.map((pattern) => runNode([test], { pattern, ran })), ...(hasMore ? [runNode([test], { skipped: patterns, ran })] : [])];
}

async function runAll(tests, ran) {
	const specs = tests.filter(isSpec);
	const apart = tests.length < MANY ? tests.filter((test) => !isSpec(test)).map((test) => [test, runApart(test, ran)]).filter(([, runs]) => runs.length > 0) : [];
	const split = new Set(apart.map(([test]) => test));
	return Promise.all([
		runNode(tests.filter((test) => !isSpec(test) && !split.has(test)), { ran }),
		...apart.flatMap(([, runs]) => runs),
		specs.length > 0 ? runLune("", specs.map(specName)) : undefined,
	]);
}

function report(results, startedAt) {
	const [passed, failed] = ["passed", "failed"].map((key) => results.reduce((sum, result) => sum + (result?.[key] ?? 0), 0));
	console.log(`${passed} passed, ${failed} failed in ${((performance.now() - startedAt) / 1000).toFixed(1)}s`);
	if (failed > 0) process.exitCode = 1;
	return passed + failed;
}

// Each of several runs at once listens for how the process ends.
process.setMaxListeners(0);
const files = trackedFiles();
const uses = new Uses(files);
const tests = files.filter((file) => isTest(file) && existsSync(join(REPO, file)));
const args = process.argv.slice(2);
const isEverything = args[0] === "--all";
const text = isEverything ? "" : args.join(" ");
const startedAt = performance.now();

if (text) {
	const wanted = text.replaceAll("\\", "/").toLowerCase();
	const whole = tests.filter((test) => test.toLowerCase().includes(wanted));
	const byName = tests.filter((test) => !isSpec(test) && !whole.includes(test) && uses.mayNameTest(test, text));
	console.log(`running tests named "${text}"${whole.length > 0 ? `, and all of ${names(whole)}` : ""}`);
	const ran = report(await Promise.all([runAll(whole), runNode(byName, { pattern: new RegExp(escaped(text), "i") }), whole.some(isSpec) ? undefined : runLune(text, [])]).then((all) => all.flat()), startedAt);
	if (ran === 0) {
		console.log(`no test or test file is named like "${text}"`);
		process.exitCode = 1;
	}
} else {
	const { changed, base, since } = changedFiles();
	if (changed.length === 0) console.log("nothing changed since main, so there is nothing to run");
	else {
		const { run: picked, left, unproven, why } = affected(uses, tests, changed);
		const running = isEverything ? [...picked, ...left] : picked;
		console.log(`${plural(changed.length, "file")} changed since ${since}. ${why ?? `Running ${running.length} of ${tests.length} test files: ${names(running)}`}`);
		const ran = !isEverything && unproven.length > 0 ? new Ran(unproven.map(({ file }) => builtUrl(file))) : undefined;
		const results = await runAll(running, ran);
		const more = new Set();
		// Loading a file proves nothing about it: a change that no quick test ran needs the slow ones.
		for (const { file, slow } of ran && results.every((result) => !result?.failed) ? unproven : []) {
			const lines = ran.linesOf(builtUrl(file));
			const edited = changedLines(file, base);
			// Git shows no lines of a file it doesn't know yet.
			const unrun = (edited.length > 0 ? edited : [...lines.keys()]).find((line) => lines.get(line) === false);
			if (unrun === undefined) continue;
			console.log(`Line ${unrun} of ${file} never ran in those, so also: ${names(slow)}`);
			for (const test of slow) if (!running.includes(test)) more.add(test);
		}
		ran?.remove();
		if (more.size > 0) results.push(...(await runAll([...more])));
		report(results, startedAt);
		const rest = left.filter((test) => !more.has(test));
		if (rest.length > 0 && !isEverything) console.log(`Not run: ${names(rest)}. They reach the change too, but start whole programs: add --all, or run the check`);
	}
}
