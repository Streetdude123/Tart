// The live runner end to end: its own process and server, against a simulated Studio playing the fixture.
import test, { describe } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { bench } from "./live/bench.mjs";
import { COMPARING, renameShared, rewireEntry } from "./live/build.mjs";
import { phases, pluginsFor } from "./live/checks.mjs";
import { editConnections, soloConnections } from "./live/connections.mjs";
import { toolsEngine } from "./live/engine.mjs";
import { styles } from "./live/styles.mjs";
import { encodePng, Surface } from "../dist/image.js";
import { Facts, NOT_RECORDED, readFacts } from "./live/facts.mjs";
import { canReuse, ofFixture, removeOurs } from "./live/fixture-window.mjs";
import { Passes, readNow } from "./live/passes.mjs";
import { PluginGraph, readPlugin } from "./live/plugin-graph.mjs";
import { entryOf, holds, parse, slice } from "./live/slices.mjs";
import { Trace } from "./live/trace.mjs";
import { sandbox } from "./harness.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url)).replace(/\\/g, "/").replace(/\/$/, "");
const skip = spawnSync("lune", ["--version"]).status === 0 ? false : "lune isn't installed";

/** Runs the runner with `args` against one simulated window. */
async function live(t, args, { name = "TartLiveFixture.rbxl", broken } = {}) {
	const box = await sandbox();
	const token = randomBytes(32).toString("hex");
	writeFileSync(join(box.home, "token"), token);
	const runner = spawn(process.execPath, [join(root, "server/scripts/live/run.mjs"), "--port", String(box.port), "--home", box.home, ...args]);
	let studio;
	t.after(() => {
		studio?.kill();
		runner.kill();
		box.remove();
	});
	let output = "";
	let ask;
	const asked = new Promise((resolve) => (ask = resolve));
	const read = (chunk) => {
		output += chunk;
		if (output.includes(">>    Open ")) ask();
	};
	runner.stdout.on("data", read);
	runner.stderr.on("data", read);
	const exited = new Promise((resolve) => runner.once("close", resolve));

	// It says this once its server is up; a window that dials sooner waits a second before it tries again.
	await Promise.race([asked, exited]);
	const setup = { root, port: String(box.port), token, patience: 20, broken, windows: [{ name, placeId: 0 }] };
	studio = spawn("lune", ["run", "tests/sim/Studio", JSON.stringify(setup)], { cwd: root });
	// The plugin's own warnings say why a connection dropped, such as this machine being out of ports.
	let warnings = "";
	studio.stdout.on("data", (chunk) => (warnings += String(chunk).split("\n").filter((line) => line.includes('"warn"')).join("\n")));
	const code = await exited;
	const results = Object.fromEntries([...output.matchAll(/^(pass|FAIL|skip) {2}([\w-]+(?: \w+)*) {2,}(.*)$/gm)].map(([, status, check, value]) => [check, { status, value }]));
	return { code, output: `${output}\n${warnings}`, results };
}

// Kept to what the sim models; tests/Contract.spec.luau holds the other stand-in to the rest.
const IN_EDIT = [
	"deferOrder", "deferSelf", "eventOrder", "httpBody1024KB", "httpBodyOver1024KB", "jsonGap", "jsonInfinity", "jsonMixedTable",
	"logHistoryAtOnce", "printAfterDefer", "printAfterTwoFrames", "printBeforeYield", "printOrder",
];
const IN_TEST = ["bootOrder", "clientRequest", "editModeDuringSolo", "editModeDuringTwoClients", "linkArrival", "linkCountSolo", "linkCountTwoClients", "linkLoss", "streamClients"];

/** The simulated Studio has to answer as the real one did. */
function matchesStudio(saved, names, output) {
	const [real, simulated] = [readFacts(), readFacts(saved)];
	for (const name of names) {
		assert.deepEqual(simulated[name], { answer: real[name].answer, studio: "simulated" }, `${name}\n${output}`);
	}
}

const failed = (results) => Object.entries(results).filter(([, { status }]) => status !== "pass").map(([name]) => name);
/** Every check that a Studio broken as below must fail, so the healthy one has to pass them all. */
const EDITING = ["undo-read", "logpoints-gone", "swap-one"];
const CONNECTING = ["solo-leaves-nothing", "window-cut"];

describe("the live runner", { concurrency: 5 }, () => {
test("a working Studio passes, a check that throws fails alone, and every playtest is ended", { skip }, async (t) => {
	const saved = join(mkdtempSync(join(tmpdir(), "tart-facts-")), "facts.json");
	// The sim has no QueryDescendants and no profiler, and swap-one's test is still open when profile-counts throws.
	const throwing = ["query-descendants", "profile-counts"];
	const only = [...throwing, "facts-edit", "big-frame", "remotes-both-ways", ...EDITING];
	const { code, output, results } = await live(t, ["--only", only.join(","), "--record", saved]);
	assert.deepEqual(Object.keys(results).sort(), [...only, "clean after tools", "clean after the run"].sort(), output);
	// It stands for only some of the facts, which are compared below.
	assert.deepEqual(failed(results).filter((name) => name !== "facts-edit").sort(), throwing.sort(), output);
	assert.match(results["clean after the run"].value, /^0 playtest links/);
	assert.equal(code, 1);
	matchesStudio(saved, IN_EDIT, output);
});

test("a working Studio passes with one client and with two", { skip }, async (t) => {
	const saved = join(mkdtempSync(join(tmpdir(), "tart-facts-")), "facts.json");
	const only = [...CONNECTING, "own-sockets", "swap-two", "facts-solo", "facts-two", "two-reach", "two-stop"];
	const { output, results } = await live(t, ["--only", only.join(","), "--record", saved]);
	assert.deepEqual(Object.keys(results).sort(), [...only, "clean after the run"].sort(), output);
	// The simulated Studio is one process, so nothing was seen to close.
	assert.deepEqual(failed(results).filter((name) => name !== "facts-solo"), ["two-stop"], output);
	matchesStudio(saved, IN_TEST, output);
});

test("a check is left out until something it used changes, and one that failed never is", { skip }, async (t) => {
	const file = join(mkdtempSync(join(tmpdir(), "tart-passes-")), "passes.json");
	const passing = ["list-5000", "big-frame", "own-sockets", "swap-one", "stop-is-true"];
	const args = ["--passes", file];
	const { output } = await live(t, [...args, "--only", [...passing, "query-descendants"].join(",")]);
	const now = readNow({ findStudio: () => "a window of your own" });
	const due = (other = {}) => new Passes(file, { ...now, ...other }).choose(phases);
	const again = (other) => passing.filter((name) => due(other).why.has(name));
	const edited = (map, key, change = (text) => `${text}\n-- edited`) => {
		assert.ok(map.has(key), key);
		assert.notEqual(change(map.get(key)), map.get(key), key);
		return new Map(map).set(key, change(map.get(key)));
	};
	assert.deepEqual(again(), [], output);
	assert.equal(due().why.get("query-descendants"), "hasn't passed here");
	assert.deepEqual(again({ studio: "a newer one" }), passing);

	const ofTart = passing.filter((name) => name !== "big-frame");
	assert.deepEqual(again({ modules: edited(now.modules, "Bridge/init.luau") }), ofTart);
	assert.deepEqual(again({ modules: edited(now.modules, "Tools/TryScripts.luau") }), ["swap-one"]);
	assert.deepEqual(again({ data: edited(now.data, "server/scripts/check-swap.luau") }), ["swap-one"]);
	assert.deepEqual(again({ js: edited(now.js, "checks/live/connections.mjs", (text) => text.replace("await tap.frame(", "await tap.frame (")) }), ["big-frame"]);
	assert.deepEqual(again({ js: edited(now.js, "server/bridge/registry.js", (text) => text.replaceAll("this.", "this .")) }), ofTart);
	assert.deepEqual(again({ js: edited(now.js, "server/ui.js", (text) => text.replaceAll("    return", "    void 0;\n    return")) }), []);
	// Nothing here uses it, but the plugin has to load with it.
	const unused = due({ modules: edited(now.modules, "Tools/UploadImage.luau") });
	assert.deepEqual(passing.filter((name) => unused.why.has(name)), ["own-sockets"]);

	const listed = (await live(t, [...args, "--list"])).output;
	for (const name of passing) assert.match(listed, new RegExp(`^ {8}${name} `, "m"));
	assert.match(listed, /^  runs {2}query-descendants .*\[hasn't passed here\]/m);
});

test("what a check used is found again wherever it moved, and not once it's different", () => {
	const text = `import { sleep } from "./a.mjs";
const USED = 1;
const OTHER = 2;
function ran() {
	return USED + sleep();
}
function idle() {
	return OTHER;
}
`;
	const old = parse(text);
	const files = new Map([["b.mjs", old], ["a.mjs", parse("export const sleep = () => 1;\n")]]);
	const cuts = slice(files, new Map([["b.mjs", [{ from: 3, to: 5, ran: true }, { from: 6, to: 8, ran: false }]]]));
	assert.deepEqual([...cuts.keys()].sort(), ["a.mjs", "b.mjs"]);
	const still = (from, to) => holds(old, parse(text.replace(from, to)), cuts.get("b.mjs"));
	assert.ok(still("return OTHER", "return -OTHER"));
	assert.ok(still("const OTHER = 2;", "// Why.\nconst OTHER = 3;\nconst MORE = 4;"));
	assert.ok(!still("const USED = 1;", "const USED = 2;"));
	assert.ok(!still("return USED", "return -USED"));
	assert.ok(!still('"./a.mjs"', '"./c.mjs"'));
	assert.ok(!still("const OTHER", "sideEffect();\nconst OTHER"));
});

test("every check is written down where its own text can be found, and every module of the plugin is accounted for", () => {
	const texts = [...readNow({ findStudio: () => undefined }).js].filter(([file]) => file.startsWith("checks/")).map(([, text]) => parse(text));
	const lost = phases.flatMap((phase) => phase.checks).filter(({ name }) => !texts.some((text) => entryOf(text, name))).map(({ name }) => name);
	assert.deepEqual(lost, []);
	const graph = new PluginGraph(readPlugin(join(root, "src/plugin")));
	assert.deepEqual(graph.unread, []);
	// What takes a module's place in the game is named only as it's put there.
	assert.deepEqual(graph.loose, ["BridgeInGame.luau", "Exec/GameVmInGame.luau", "Exec/HostInGame.luau"]);
	assert.ok(graph.used(new Set(["run_timeline"])).has("Timeline/Runtime.luau"));
	assert.ok(!graph.used(new Set(["run_luau"])).has("Timeline/Runtime.luau"));
	assert.ok(graph.used(new Set(["run_luau", "Remotes"])).has("Lib/Remotes.luau"));
});

// Each check meets a Studio broken in the way it is there to notice.
for (const [broken, only] of [
	[["breakpoints stay", "Source comes back changed", "empty recordings leave a step"], EDITING],
	[["no own sockets", "clients trade places"], CONNECTING],
]) {
	test(`checks fail in a Studio where ${broken.join(", ")}`, { skip }, async (t) => {
		const { code, output, results } = await live(t, ["--only", only.join(",")], { broken });
		assert.deepEqual(failed(results).sort(), [...only].sort(), output);
		assert.match(results["clean after the run"].value, /^0 playtest links/);
		assert.equal(code, 1);
	});
}

test("only the fixture's own Studio processes may be ended", () => {
	const file = "C:\\repo\\.local\\live\\TartLiveFixture.rbxl";
	const studio = '"C:\\Roblox\\RobloxStudioBeta.exe"';
	const opened = { id: 7, at: 50_000 };
	const isOurs = (process) => ofFixture([{ id: 1, started: 1_000, title: "", command: studio, ...process }], file, opened).length === 1;
	const inTest = (path) => ({ title: "Server - Roblox Studio", command: `${studio} -task StartServer -localProjectFile ${path} -placeId 0 -editpid 7` });
	for (const ours of [
		{ title: `${file} - Roblox Studio` },
		{ id: 7, started: 49_000, title: "Roblox Studio" },
		{ command: `${studio} "${file}"` },
		inTest("C:/repo/.local/live/TartLiveFixture.rbxl"),
		inTest('"C:/repo/.local/live/TartLiveFixture.rbxl"'),
	]) assert.ok(isOurs(ours), JSON.stringify(ours));
	for (const theirs of [
		{},
		{ title: "C:\\games\\Burritos.rbxl - Roblox Studio" },
		{ title: `${file}x - Roblox Studio` },
		{ title: "D:\\other\\TartLiveFixture.rbxl - Roblox Studio" },
		// The number of a process that is gone goes to another one, and a window can go on to another place.
		{ id: 7, started: 90_000 },
		{ id: 7, started: 49_000, title: "Burritos - Roblox Studio" },
		{ title: "Burritos - Roblox Studio", command: `${studio} "${file}"` },
		inTest("C:/games/Burritos.rbxl"),
	]) assert.ok(!isOurs(theirs), JSON.stringify(theirs));
});

test("a kept window is used again only by the build it has loaded, and only alone", () => {
	const left = { id: 7, kept: true, files: { place: "a", this: "b" } };
	assert.equal(canReuse(left, { place: "a", this: "b" }, [{ id: 7 }]), true);
	assert.equal(canReuse(left, { place: "a" }, [{ id: 7 }]), true);
	assert.equal(canReuse(left, { place: "a", this: "c" }, [{ id: 7 }]), false);
	assert.equal(canReuse(left, { place: "a", person: "d" }, [{ id: 7 }]), false);
	assert.equal(canReuse(left, { place: "a" }, [{ id: 7 }, { id: 8 }]), false);
	assert.equal(canReuse(left, { place: "a" }, []), false);
	assert.equal(canReuse({ ...left, kept: false }, { place: "a" }, [{ id: 7 }]), false);
	assert.equal(canReuse(undefined, {}, []), false);
});

test("clearing up takes the run's own files and leaves the person's", () => {
	const folder = mkdtempSync(join(tmpdir(), "tart-plugins-"));
	const theirs = ["Tart.rbxmx", "RojoManagedPlugin.rbxm", "MyTartLive.rbxmx"];
	for (const name of [...theirs, "TartLive-this.rbxmx", "TartLiveFixture_AutoRecovery_0.rbxl"]) writeFileSync(join(folder, name), "");
	mkdirSync(join(folder, "TartLiveFolder"));
	removeOurs(folder);
	assert.deepEqual(readdirSync(folder).sort(), [...theirs, "TartLiveFolder"].sort());
	removeOurs(join(folder, "missing"));
});

test("a run installs only the plugins its checks need", () => {
	const byName = (name) => pluginsFor(phases.filter((phase) => phase.name === name));
	assert.deepEqual(byName("edit"), ["this"]);
	assert.deepEqual(byName("undo-engine"), ["this", "person"]);
	assert.deepEqual(byName("killed"), ["this", "original"]);
});

test("--trace writes who sent what, cut short and without a secret", () => {
	const path = join(mkdtempSync(join(tmpdir(), "tart-trace-")), "trace.log");
	const trace = new Trace(path);
	trace.add("#1 window", "->", Buffer.from('{"params":{"token":"abc123","tools":["' + "x".repeat(9_000)));
	trace.add("#1 window", "<-", Buffer.from("peer 2 socket ws://127.0.0.1:8801/playtest/def456"));
	const [, hello, offer] = readFileSync(path, "utf8").split("\n");
	assert.match(hello, /#1 window +-> +9038 +\{"params":\{"token":"\.\.\."/);
	assert.ok(hello.length < 400);
	assert.match(offer, /<- +\d+ +peer 2 socket ws:\/\/127\.0\.0\.1:8801\/playtest\/\.\.\.$/);
	assert.doesNotMatch(readFileSync(path, "utf8"), /abc123|def456/);
});

test("any other place is refused before anything runs in it", { skip }, async (t) => {
	const { code, output, results } = await live(t, ["--only", "edit"], { name: "Burritos.rbxl" });
	assert.match(output, /^refused: the connected place is Burritos_\w+, not TartLiveFixture/m);
	assert.deepEqual(results, {});
	assert.equal(code, 2);
});

test("a fact passes only by matching what was recorded, not by going unanswered or by being new", () => {
	const compare = (answers) => new Facts().compare(answers, ["printOrder"]);
	const [recorded, facts] = [readFacts(), readFacts()];
	const fresh = Object.keys(facts).find((name) => facts[name] === NOT_RECORDED);
	assert.equal(compare({ printOrder: recorded.printOrder.answer }).ok, true);
	assert.equal(compare({ printOrder: "5 4 3 2 1" }).ok, false);
	assert.equal(compare({}).ok, false);
	if (fresh) assert.match(compare({ printOrder: recorded.printOrder.answer, [fresh]: "new" }).skip, /1 not recorded before/);
});

test("--bench times every job, says which one failed, and still ends the playtest", async () => {
	const did = [];
	const studio = {
		luau: async () => true,
		raw: async (code) => {
			if (code.includes("capture_view")) throw new Error("no picture");
			return { text: "four" };
		},
		start: async () => did.push("start"),
		stop: async () => did.push("stop") && { answered: 1, gone: 2 },
		cleanUp: async () => did.push("cleaned up") && { clean: true, detail: "0 playtest links" },
	};
	const lines = [];
	const [[label, rows]] = await bench([["this", studio]], (line) => lines.push(line), 1);
	assert.equal(label, "this");
	assert.equal(rows["server: run_luau"].chars, 4);
	assert.deepEqual(rows["capture_view, 2 views"], { problem: "no picture" });
	assert.equal(rows["playtest stop, really gone"].p50, 2);
	assert.deepEqual(did, ["start", "stop", "start", "stop", "cleaned up"]);
	assert.match(lines.join("\n"), /pass {2}clean {2}0 playtest links/);
});

test("the style checks pass on the answers hoped for, and each fails on one that isn't", async () => {
	const hoped = {
		unset: { ok: true, value: "nil", set: "7" },
		nested: { phantom: "0, 11", tag: "12", child: "13", class: "14", left: "15", right: "15", listed: "16", strong: "17", narrow: "19", under: "0" },
		phantom: {
			corner: "0, 9", off: "false", named: "4", gradient: "true", shadow: "true", plain: "0",
			missingCorner: "raised GetStyled: Selector segment 'UICorner' not found (pseudo-instance does not exist)",
			missingStroke: "raised GetStyled: Selector segment 'UIStroke' not found (pseudo-instance does not exist)",
		},
		tokens: { one: "21", two: "21", stored: "$LiveAlias" },
		soon: { ms: 16, value: "31", corner: "0, 8" },
	};
	const spoiled = { unset: { ok: false }, nested: { class: "0" }, phantom: { missingCorner: "0, 8" }, tokens: { two: "0" }, soon: { value: "0" } };
	const plain = (red, green, blue) => {
		const surface = new Surface(2, 2);
		surface.pixels.set(Array.from({ length: 4 }, () => [red, green, blue, 255]).flat());
		return encodePng(surface);
	};
	const answers = { text: "7 of 8 checks failed: 1 boxes, 0 painted plates\nBackgroundColor3 rgb(255, 0, 0), from a rule", images: [plain(255, 0, 0)] };
	const run = (check, change, raw) => check.run({ studio: { probe: async (_, { args }) => ({ ...hoped[args.ask], ...change?.[args.ask] }), raw: async () => ({ ...answers, ...raw }) } });
	for (const check of styles) {
		const good = await run(check);
		assert.equal(good.ok, true, good.value);
		assert.equal((await run(check, spoiled)).ok, false, check.name);
	}
	const soon = styles.find((check) => check.name === "style-soon");
	for (const unstyled of [{ text: answers.text.replace("1 boxes", "2 boxes") }, { text: answers.text.replace("from a rule", "class default") }, { images: [plain(255, 255, 255)] }]) {
		assert.equal((await run(soon, undefined, unstyled)).ok, false);
	}
});

test("a frame that Studio doesn't answer, or drops its connection over, fails its check", async () => {
	const { run } = editConnections.find((check) => check.name === "big-frame");
	const tap = (took, isOpen) => ({ window: () => ({ isOpen, cut() {} }), frame: async () => took, until: async () => true });
	assert.equal((await run({ tap: tap(30, true) })).ok, true);
	assert.equal((await run({ tap: tap(undefined, true) })).ok, false);
	assert.equal((await run({ tap: tap(30, false) })).ok, false);
});

test("a playtest DataModel without a socket of its own fails its check", async () => {
	const { run } = soloConnections.find((check) => check.name === "own-sockets");
	const tap = (open) => ({ own: (role) => open.filter((each) => !role || each === role), until: async (find) => find() });
	assert.equal((await run({ tap: tap(["server", "client"]) })).ok, true);
	assert.equal((await run({ tap: tap(["server"]) })).ok, false);
});

test("a RemoteFunction call that nobody recorded, or with a wrong answer, fails its check", async () => {
	const { run } = toolsEngine.find((check) => check.name === "remotes-both-ways");
	const calls = (args, results, direction) => ({ args, results, direction });
	const heard = (Ask) => ({
		Named: calls("1", "2", "client to server"), Anonymous: calls("5", undefined, "client to server"), Plain: calls("tick", undefined, "client to server"), Ask,
	});
	const studio = (seen) => ({ luau: async () => "", probe: async (name) => (name === "sources" ? { count: 1, changed: [] } : seen) });
	const status = async (Ask) => (await run({ studio: studio(heard(Ask)) })).ok;
	assert.equal(await status(calls("1", "1001", "server to client")), true);
	assert.equal(await status(calls("1", "1002", "server to client")), false);
	assert.equal(await status(undefined), false);
});

test("one stop that left a playtest linked is enough to fail the check on stops", async () => {
	const { run } = phases.flatMap((phase) => phase.checks).find((check) => check.name === "stop-is-true");
	const stop = (leftOver) => ({ answered: 900, leftOver, gone: 950 });
	assert.equal((await run({ studio: { stops: [stop(0), stop(0)] } })).ok, true);
	assert.equal((await run({ studio: { stops: [stop(0), stop(1)] } })).ok, false);
});

test("--bench marks what got slower or longer, and leaves alone what only wobbled", () => {
	const lines = [];
	const before = { steady: { p50: 20, p95: 30 }, median: { p50: 20, p95: 60 }, tail: { p50: 20, p95: 30 }, tiny: { p50: 1, p95: 2, chars: 40 }, wordy: { p50: 5, chars: 400 }, broken: { p50: 5 } };
	const after = { steady: { p50: 21, p95: 32 }, median: { p50: 30, p95: 60 }, tail: { p50: 20, p95: 60 }, tiny: { p50: 1.9, p95: 4, chars: 55 }, wordy: { p50: 5, chars: 800 }, broken: { problem: "no answer" } };
	bench.print([["original", before], ["this", after]], (line) => lines.push(line));
	const text = lines.join("\n");
	assert.match(text, /^median .*WORSE: p50 \+50%$/m);
	assert.match(text, /^tail .*WORSE: p95 \+100%$/m);
	assert.match(text, /^wordy .*WORSE: chars \+100%$/m);
	assert.match(text, /^broken .*WORSE: now fails$/m);
	assert.match(text, /4 of 6 got worse: median; tail; wordy; broken/);
});

test("the test plugin shares no name with another Tart in the same Studio", () => {
	const plugin = mkdtempSync(join(tmpdir(), "tart-names-"));
	cpSync(join(root, "src/plugin"), plugin, { recursive: true });
	renameShared(plugin, "this");
	const text = readdirSync(plugin, { recursive: true }).filter((name) => name.endsWith(".luau")).map((name) => readFileSync(join(plugin, name), "utf8")).join("\n");
	assert.match(text, /__TARTLIVE_this_/);
	assert.doesNotMatch(text, /__TART_|"Tart(_Panel|Player|ViewLend|ViewTake)"/);
});

test("the test plugin only wakes in the fixture, and keeps its own server and settings", () => {
	const source = readFileSync(join(root, "src/plugin/init.server.luau"), "utf8").replaceAll("\r\n", "\n");
	const entry = rewireEntry(source, 8801, "abc");
	assert.ok(entry.indexOf("isFixture()") < entry.indexOf("require(script.Bridge)"));
	assert.doesNotMatch(entry, /GetSetting\("(?!live_)|SetSetting\("(?!live_)/);
	const compared = rewireEntry(source, 8802, "abc", true);
	assert.ok(!entry.includes(COMPARING) && compared.indexOf(COMPARING) < compared.indexOf("require(script.Bridge)"));
	assert.throws(() => rewireEntry(source.replaceAll('"token"', '"key"'), 8801, "abc"), /update rewireEntry/);
});
});
