#!/usr/bin/env node
// How much would the tests notice? Breaks each changed line once, in copies, and lists the breakages no test caught.
//
//   node server/scripts/mutate.mjs <git range> [--minutes 5] [--only ts|luau] [--match <path part,path part>]
//
// Slow on purpose, so nothing runs it but you. Copies live in .local/mutate and are deleted afterwards.

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire, SourceMap } from "node:module";
import { availableParallelism, constants, homedir, setPriority } from "node:os";
import { basename, delimiter, dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import ts from "typescript";
import { apply, luauBreakages, tsBreakages } from "./mutate/breakages.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
// Inside the repo, so the copies find its node_modules.
const ROOT = join(REPO, ".local", "mutate");
const WORKERS = Math.max(1, Math.floor(availableParallelism() / 3));
// These only start a server and kill it, so what they covered is never written down.
const SPAWNS_SERVERS = /from "\.\/harness\.mjs"/;
const SIM_TEST = "scripts/test-studio-sim.mjs";
const IN_SIM = /^src\/plugin\/(Bridge|Playtest|Timeline)\/|Tools\/(Peer|Playtest|RunTimeline|TimelinePart)\.luau$/;
// A broken one of these could leave a server running, or reach the person's own.
const LEAVE_ALONE = /spawn|daemon|process\.kill|GIZMO_|homedir|rmSync/i;
const NEVER_RUN = new Set(["scripts/test-live-runner.mjs"]);

const { values: options, positionals } = parseArgs({
	allowPositionals: true,
	options: { minutes: { type: "string", default: "5" }, only: { type: "string" }, match: { type: "string", default: "" } },
});
const range = positionals[0];
if (!range) {
	console.error("usage: node server/scripts/mutate.mjs <git range> [--minutes 5] [--only ts|luau] [--match <path part,path part>]");
	process.exit(2);
}

const git = (...args) => execFileSync("git", ["-C", REPO, ...args], { encoding: "utf8", maxBuffer: 1 << 28 });
const slashes = (path) => path.replaceAll("\\", "/");
const say = (line) => console.log(line);

function filesUnder(dir, wanted) {
	return readdirSync(dir, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile() && wanted(entry.name))
		.map((entry) => slashes(relative(dir, join(entry.parentPath, entry.name))));
}

/** File path to the set of lines the range added or changed, numbered as they are at its end. */
function changedLines() {
	const files = new Map();
	let current;
	for (const line of git("diff", "-U0", "--no-color", range, "--", "server/src", "src/plugin").split("\n")) {
		if (line.startsWith("+++ ")) {
			const file = line.slice(6);
			current = /\.(ts|luau)$/.test(file) && !file.endsWith(".test.ts") && options.match.split(",").some((part) => file.includes(part)) ? new Set() : undefined;
			if (current) files.set(file, current);
		}
		const hunk = current && line.match(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/);
		if (hunk) for (let offset = 0; offset < Number(hunk[2] ?? 1); offset++) current.add(Number(hunk[1]) + offset);
	}
	return files;
}

/** The real lune, since Rokit's stand-in for it needs the home folder the tests don't get. */
function findLune() {
	const version = spawnSync("lune", ["--version"], { encoding: "utf8" }).stdout?.match(/[\d.]+/)?.[0];
	const folder = join(homedir(), ".rokit", "tool-storage", "lune-org", "lune", version ?? "");
	return version && existsSync(folder) ? folder : undefined;
}

const lune = findLune();
const everything = new Set();

function environment(dir) {
	const home = join(dir, "home");
	mkdirSync(join(home, "Temp"), { recursive: true });
	const env = { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, APPDATA: home, TEMP: join(home, "Temp"), TMP: join(home, "Temp") };
	for (const key of Object.keys(env)) if (key.startsWith("GIZMO_") || key.toUpperCase() === "NODE_V8_COVERAGE") delete env[key];
	const path = Object.keys(env).find((key) => key.toUpperCase() === "PATH");
	if (lune) env[path] = `${lune}${delimiter}${env[path]}`;
	return { ...env, GIZMO_NO_DAEMON: "1", GIZMO_PLUGINS_DIR: home, GIT_CEILING_DIRECTORIES: ROOT };
}

function killTree(child) {
	if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
	else {
		try {
			process.kill(-child.pid, "SIGKILL");
		} catch {
			// already gone
		}
	}
}

/** "pass", "fail", or "hang" once `limitMs` is over. */
function run(command, args, cwd, env, limitMs, heard) {
	return new Promise((resolve) => {
		const startedAt = performance.now();
		const child = spawn(command, args, { cwd, env, stdio: ["ignore", heard ? "pipe" : "ignore", "ignore"], windowsHide: true, detached: process.platform !== "win32" });
		child.stdout?.setEncoding("utf8").on("data", heard);
		everything.add(child);
		try {
			setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL);
		} catch {
			// it already ended
		}
		let hung = false;
		const timer = setTimeout(() => {
			hung = true;
			killTree(child);
		}, limitMs);
		child.once("close", (code) => {
			clearTimeout(timer);
			everything.delete(child);
			resolve({ outcome: hung ? "hang" : code === 0 ? "pass" : "fail", ms: performance.now() - startedAt });
		});
	});
}

/** Runs `work(item, worker)` over `items`, one at a time per worker, until they or the time run out. */
async function share(items, work, until = Infinity) {
	let next = 0;
	await Promise.all(
		Array.from({ length: WORKERS }, async (_, worker) => {
			while (next < items.length && Date.now() < until) await work(items[next++], worker);
		}),
	);
	return next;
}

const FIRST_PORT = 18790;
const IS_CODE = /\.(ts|js|mjs|luau)$/;

/** A broken setting falls back to its default port, which must be neither the person's own bridge's nor another copy's. */
function withPort(source, worker) {
	return source.replace(/\b(?:1?8791|18790)\b/g, String(FIRST_PORT + worker));
}

function makeCopies() {
	rmSync(ROOT, { recursive: true, force: true });
	const first = join(ROOT, "0");
	mkdirSync(first, { recursive: true });
	const end = range.split("..").at(-1) || "HEAD";
	const files = git("ls-tree", "-r", "--name-only", end, "--", "server", "src", "tests", "package.json").split("\n").filter(Boolean);
	const contents = spawnSync("git", ["-C", REPO, "cat-file", "--batch"], { input: files.map((file) => `${end}:${file}\n`).join(""), maxBuffer: 1 << 28 }).stdout;
	let at = 0;
	for (const file of files) {
		const headerEnd = contents.indexOf(10, at);
		const size = Number(contents.toString("utf8", at, headerEnd).split(" ")[2]);
		const bytes = contents.subarray(headerEnd + 1, headerEnd + 1 + size);
		at = headerEnd + 2 + size;
		mkdirSync(dirname(join(first, file)), { recursive: true });
		writeFileSync(join(first, file), IS_CODE.test(file) ? withPort(bytes.toString("utf8"), 0) : bytes);
	}
	const tsc = join(dirname(createRequire(import.meta.url).resolve("typescript")), "tsc.js");
	execFileSync(process.execPath, [tsc, "-p", join(first, "server")], { stdio: "inherit" });
	writeFileSync(join(first, "tests", "mutate-run.luau"), LUAU_RUNNER);
	const naming = ["server", "src", "tests"].flatMap((folder) => filesUnder(join(first, folder), (name) => IS_CODE.test(name)).map((file) => `${folder}/${file}`))
		.filter((file) => readFileSync(join(first, file), "utf8").includes(String(FIRST_PORT)));
	for (let worker = 1; worker < WORKERS; worker++) {
		const copy = join(ROOT, String(worker));
		cpSync(first, copy, { recursive: true });
		for (const file of naming) writeFileSync(join(copy, file), withPort(readFileSync(join(copy, file), "utf8"), worker));
	}
	return first;
}

const LUAU_RUNNER = `
local fs = require("@lune/fs")
local luau = require("@lune/luau")
local process = require("@lune/process")
if process.args[1] == "compile" then
	local bad = {}
	for _, name in fs.readDir(process.args[2]) do
		if not pcall(luau.compile, fs.readFile(process.args[2] .. "/" .. name)) then table.insert(bad, name) end
	end
	fs.writeFile(process.args[2] .. ".bad", table.concat(bad, "\\n"))
	process.exit(0)
end
for _, name in process.args do
	for case, check in (require)("./" .. name .. ".spec") do
		local ok, problem = pcall(check)
		if not ok then print(case, problem) process.exit(1) end
	end
end
process.exit(0)
`;

const compilerOptions = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext };

/** The JavaScript for a broken file, or undefined when the breakage doesn't even parse. */
function transpile(source, fileName) {
	const { outputText, diagnostics } = ts.transpileModule(source, { compilerOptions, fileName, reportDiagnostics: true });
	return diagnostics?.length ? undefined : outputText;
}

const distOf = (file) => file.replace("server/src/", "server/dist/").replace(/\.ts$/, ".js");

/** Lines of each TypeScript file that `coverageDir` says ran. */
function coveredLines(coverageDir, copy) {
	const covered = new Map();
	for (const name of existsSync(coverageDir) ? readdirSync(coverageDir) : []) {
		const { result } = JSON.parse(readFileSync(join(coverageDir, name), "utf8"));
		for (const { url, functions } of result) {
			const path = url.split("?")[0];
			const dist = pathToFileURL(join(copy, "server", "dist")).href;
			if (!path.startsWith(dist) || path.endsWith(".test.js")) continue;
			const script = fileURLToPath(path);
			const code = readFileSync(script, "utf8");
			const map = new SourceMap(JSON.parse(readFileSync(`${script}.map`, "utf8")));
			const ran = new Uint8Array(code.length).fill(1);
			// Inner ranges come after the ones that hold them.
			for (const { ranges } of functions) for (const { startOffset, endOffset, count } of ranges) ran.fill(count > 0 ? 1 : 0, startOffset, endOffset);
			const file = `server/src/${slashes(relative(join(copy, "server", "dist"), script)).replace(/\.js$/, ".ts")}`;
			const lines = covered.get(file) ?? new Set();
			covered.set(file, lines);
			let [line, column] = [0, 0];
			for (let offset = 0; offset < code.length; offset++) {
				if (ran[offset] && /[\w({!]/.test(code[offset])) {
					const entry = map.findEntry(line, column);
					if (entry.originalLine !== undefined) lines.add(entry.originalLine + 1);
				}
				if (code[offset] === "\n") [line, column] = [line + 1, 0];
				else column += 1;
			}
		}
	}
	return covered;
}

/** Every test there is, with how long it takes and what it's known to reach. Tests that fail unbroken are left out. */
async function readTests(first) {
	const server = join(first, "server");
	const tests = [
		...filesUnder(join(server, "dist"), (name) => name.endsWith(".test.js")).map((file) => `dist/${file}`),
		...filesUnder(join(server, "scripts"), (name) => /^test-.*\.mjs$/.test(name)).map((file) => `scripts/${file}`),
	]
		.filter((name) => !NEVER_RUN.has(name))
		.map((name) => ({ name, kind: "node", source: readFileSync(join(server, name), "utf8") }));
	for (const file of lune ? filesUnder(join(first, "tests"), (name) => name.endsWith(".spec.luau")) : []) {
		tests.push({ name: basename(file, ".spec.luau"), kind: "luau", source: readFileSync(join(first, "tests", file), "utf8") });
	}
	await share(tests, async (test, worker) => {
		const copy = join(ROOT, String(worker));
		if (test.kind === "luau") test.reaches = await filesReached(test, copy);
		const coverage = join(ROOT, "coverage", test.name.replaceAll("/", "_"));
		Object.assign(test, await runTest(test, copy, 90_000, test.kind === "node" ? { NODE_V8_COVERAGE: coverage } : {}));
		if (test.kind === "node") test.covers = coveredLines(coverage, copy);
	});
	const broken = tests.filter((test) => test.outcome !== "pass");
	if (broken.length > 0) say(`left out, since they fail with nothing broken: ${broken.map((test) => test.name).join(", ")}`);
	return tests.filter((test) => test.outcome === "pass").sort((a, b) => a.ms - b.ms);
}

const REACHED = "\u0001reached ";

/** The plugin files a spec loads, heard from a line each one prints as it starts. */
async function filesReached(test, copy) {
	const plugin = join(copy, "src", "plugin");
	const whole = filesUnder(plugin, (name) => name.endsWith(".luau")).map((file) => [file, readFileSync(join(plugin, file))]);
	let output = "";
	try {
		for (const [file, source] of whole) writeFileSync(join(plugin, file), `print("\\1reached src/plugin/${file}") ${source}`);
		await runTest(test, copy, 90_000, {}, (text) => (output += text));
	} finally {
		for (const [file, source] of whole) writeFileSync(join(plugin, file), source);
	}
	return new Set(output.split("\n").filter((line) => line.startsWith(REACHED)).map((line) => line.slice(REACHED.length).trim()));
}

function runTest(test, copy, limitMs, extra = {}, heard = undefined) {
	const env = { ...environment(copy), ...extra };
	if (test.kind === "luau") return run(join(lune, process.platform === "win32" ? "lune.exe" : "lune"), ["run", "tests/mutate-run", test.name], copy, env, limitMs, heard);
	return run(process.execPath, ["--test", "--test-concurrency=1", test.name], join(copy, "server"), env, limitMs);
}

function relatedTests(breakage, tests) {
	const { file, line } = breakage;
	if (file.endsWith(".ts")) {
		const sure = tests.filter((test) => test.covers?.get(file)?.has(line));
		// A server started as its own process may reach the line too, but those tests are slow, so they're only for lines nothing else runs.
		return sure.length > 0 ? sure : tests.filter((test) => test.kind === "node" && SPAWNS_SERVERS.test(test.source));
	}
	const inSim = tests.filter((test) => test.name === SIM_TEST && IN_SIM.test(file));
	return [...tests.filter((test) => test.reaches?.has(file)), ...inSim];
}

function dropUnparsable(breakages, sources, first) {
	const usable = [];
	const folder = join(ROOT, "compile");
	mkdirSync(folder, { recursive: true });
	for (const [index, breakage] of breakages.entries()) {
		const text = apply(sources.get(breakage.file), breakage);
		if (breakage.file.endsWith(".luau")) writeFileSync(join(folder, `${index}.luau`), text);
		else {
			breakage.built = transpile(text, breakage.file);
			if (breakage.built !== undefined) usable.push(breakage);
		}
	}
	if (lune) {
		execFileSync(join(lune, process.platform === "win32" ? "lune.exe" : "lune"), ["run", "tests/mutate-run", "compile", folder], { cwd: first, stdio: "ignore" });
		const bad = new Set(readFileSync(`${folder}.bad`, "utf8").split("\n"));
		usable.push(...breakages.filter((breakage, index) => breakage.file.endsWith(".luau") && !bad.has(`${index}.luau`)));
	}
	return usable;
}

/** The same order every time, spread over all the files. */
function shuffled(items) {
	let seed = 42;
	const random = () => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648;
	return items.map((item) => [random(), item]).sort(([a], [b]) => a - b).map(([, item]) => item);
}

function sweepProcesses() {
	for (const child of everything) killTree(child);
	if (process.platform !== "win32") return;
	// A broken server can outlive the test that started it.
	const query = "Get-CimInstance Win32_Process -Filter \"Name='node.exe' or Name='lune.exe'\" | Where-Object { $_.CommandLine -and $_.CommandLine.Replace('\\\\', '\\').Contains($env:MUTATE_ROOT) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }";
	spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", query], { env: { ...process.env, MUTATE_ROOT: ROOT }, windowsHide: true });
}

async function main() {
	const startedAt = Date.now();
	const until = startedAt + Number(options.minutes) * 60_000;
	const changed = changedLines();
	const first = makeCopies();
	const sources = new Map();
	let breakages = [];
	for (const [file, lines] of changed) {
		const isTs = file.endsWith(".ts");
		if ((options.only && options.only !== (isTs ? "ts" : "luau")) || (!isTs && !lune) || !existsSync(join(first, file))) continue;
		const source = readFileSync(join(first, file), "utf8");
		sources.set(file, source);
		const text = source.split("\n");
		breakages.push(...(isTs ? tsBreakages : luauBreakages)(file, source, lines).filter(({ line }) => !LEAVE_ALONE.test(text[line - 1])));
	}
	const isNumber = ({ to }) => Number(to.endsWith(" + 1)"));
	breakages = shuffled(dropUnparsable(breakages, sources, first)).sort((a, b) => isNumber(a) - isNumber(b));
	const tests = await readTests(first);
	say(`${breakages.length} breakages, ${tests.length} test files, ${WORKERS} at a time; ready after ${Math.round((Date.now() - startedAt) / 1000)} s`);

	const tally = { fail: 0, hang: 0 };
	const missed = [];
	let unfinished = 0;
	const tried = await share(
		breakages,
		async (breakage, worker) => {
			const copy = join(ROOT, String(worker));
			const isTs = breakage.file.endsWith(".ts");
			const target = join(copy, isTs ? distOf(breakage.file) : breakage.file);
			const whole = readFileSync(target);
			writeFileSync(target, withPort(isTs ? breakage.built : apply(sources.get(breakage.file), breakage), worker));
			try {
				const related = relatedTests(breakage, tests);
				for (const test of related) {
					if (Date.now() > until) return void (unfinished += 1);
					const { outcome } = await runTest(test, copy, test.ms * 3 + 3_000);
					if (outcome !== "pass") return void (tally[outcome] += 1);
				}
				missed.push({ ...breakage, related: related.map((test) => test.name) });
			} finally {
				writeFileSync(target, whole);
			}
		},
		until,
	);

	const finished = tried - unfinished;
	say(`${finished} of ${breakages.length} tried in ${Math.round((Date.now() - startedAt) / 1000)} s: ${tally.fail + tally.hang} caught (${tally.hang} by hanging), ${missed.length} not\n`);
	missed.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
	const oneLine = (text) => text.replace(/\s+/g, " ").slice(0, 90) || "nothing";
	for (const { file, line, from, to, related } of missed) {
		say(`${file}:${line}  ${oneLine(from)}  ->  ${oneLine(to)}  ${related.length ? `(passed ${related.join(", ")})` : "(no test runs it)"}`);
	}
}

process.once("SIGINT", () => {
	sweepProcesses();
	process.exit(130);
});
try {
	await main();
} finally {
	sweepProcesses();
	rmSync(ROOT, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
