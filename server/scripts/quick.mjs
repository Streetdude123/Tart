import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join, posix } from "node:path";
import { run } from "node:test";
import { spec } from "node:test/reporters";
import { promisify } from "node:util";
import { REPO, Uses, isTest } from "./uses.mjs";

const TIMEOUT_MS = 120_000;
/** What decides how everything is built and run, which no test names. */
const TOOLING = /(^|\/)(package(-lock)?|tsconfig)\.json$|\.toml$|^server\/scripts\/(quick|uses|temp-folder|prune-dist)\.mjs$/;

const escaped = (text) => text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
const plural = (count, noun) => `${count} ${noun}${count === 1 ? "" : "s"}`;

async function listed(...args) {
	const { stdout } = await promisify(execFile)("git", ["-c", "core.safecrlf=false", ...args, "-z"], { cwd: REPO, maxBuffer: 1 << 26 });
	return stdout.split("\0").filter(Boolean);
}
const changedSince = (base) => listed("diff", "--name-only", "--no-renames", base);

function affected(uses, tests, changed) {
	const unknown = changed.find((file) => TOOLING.test(file)) ?? changed.find((file) => !tests.some((test) => uses.of(test).distance.has(file)));
	if (unknown) return { picked: tests, left: [], why: `no telling what ${unknown} affects, so everything runs` };
	const picked = new Set();
	const using = new Set();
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
	}
	return { picked: [...picked], left: [...using].filter((test) => !picked.has(test)) };
}

const builtFile = (file) => join(REPO, file.replace(/^server\/src\/(.*)\.ts$/, "server/dist/$1.js"));

async function runNode(files, pattern) {
	const count = { passed: 0, failed: 0 };
	if (files.length === 0) return count;
	const said = new Map();
	const wholeFiles = new Set(files.map(builtFile));
	const events = run({
		files: files.map(builtFile),
		concurrency: true,
		timeout: TIMEOUT_MS,
		cwd: join(REPO, "server"),
		execArgv: ["--import", "./scripts/temp-folder.mjs", "--test-force-exit"],
		...(pattern && { testNamePatterns: pattern }),
	});
	async function* failures(source) {
		for await (const event of source) {
			const { type, data } = event;
			if (type === "test:stdout" || type === "test:stderr") said.set(data.file, (said.get(data.file) ?? "") + data.message);
			// A file in which no test ran counts as one itself, which means nothing when it was asked for a name.
			if (type === "test:pass" && !(pattern && wholeFiles.has(data.name)) && data.details.type !== "suite" && !data.skip && !data.todo) count.passed++;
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

function runAll(tests) {
	const specs = tests.filter(isSpec);
	return [runNode(tests.filter((test) => !isSpec(test))), ...(specs.length > 0 ? [runLune("", specs.map(specName))] : [])];
}

async function report(runs, startedAt) {
	const results = await Promise.all(runs);
	const [passed, failed] = ["passed", "failed"].map((key) => results.reduce((sum, result) => sum + result[key], 0));
	console.log(`${passed} passed, ${failed} failed in ${((performance.now() - startedAt) / 1000).toFixed(1)}s`);
	if (failed > 0) process.exitCode = 1;
	return passed + failed;
}

const startedAt = performance.now();
const [tracked, untracked, edited] = await Promise.all([listed("ls-files", "--cached"), listed("ls-files", "--others", "--exclude-standard"), changedSince("HEAD")]);
const uncommitted = [...new Set([...edited, ...untracked])];
// Deleted ones too: what still names them is what they can break.
const files = [...new Set([...tracked, ...uncommitted])];
const uses = new Uses(files);
const tests = files.filter((file) => isTest(file) && existsSync(join(REPO, file)));
const args = process.argv.slice(2);
const isEverything = args[0] === "--all";
const text = isEverything ? "" : args.join(" ");

if (text) {
	const wanted = text.replaceAll("\\", "/").toLowerCase();
	const whole = tests.filter((test) => test.toLowerCase().includes(wanted));
	const byName = tests.filter((test) => !isSpec(test) && !whole.includes(test) && uses.mayNameTest(test, text));
	console.log(`running tests named "${text}"${whole.length > 0 ? `, and all of ${names(whole)}` : ""}`);
	const ran = await report([...runAll(whole), runNode(byName, new RegExp(escaped(text), "i")), ...(whole.some(isSpec) ? [] : [runLune(text, [])])], startedAt);
	if (ran === 0) {
		console.log(`no test or test file is named like "${text}"`);
		process.exitCode = 1;
	}
} else {
	const [changed, since] = uncommitted.length > 0 ? [uncommitted, "the last commit"] : [await changedSince("main..."), "main"];
	if (changed.length === 0) console.log("nothing changed since main, so there is nothing to run");
	else {
		const { picked, left, why } = affected(uses, tests, changed);
		const running = isEverything ? [...picked, ...left] : picked;
		console.log(`${plural(changed.length, "file")} changed since ${since}. ${why ?? `Running ${running.length} of ${tests.length} test files: ${names(running)}`}`);
		await report(runAll(running), startedAt);
		if (left.length > 0 && !isEverything) console.log(`Not run: ${names(left)}. They reach the change too, but start whole programs: add --all, or run the check`);
	}
}
