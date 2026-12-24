// The live runner end to end: its own process and server, against a simulated Studio playing the fixture.
import test, { describe } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { bench } from "./live/bench.mjs";
import { COMPARING, renameShared, rewireEntry } from "./live/build.mjs";
import { styles } from "./live/styles.mjs";
import { encodePng, Surface } from "../dist/image.js";
import { Facts, NOT_RECORDED, readFacts } from "./live/facts.mjs";
import { sandbox, startClient } from "./harness.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url)).replace(/\\/g, "/").replace(/\/$/, "");
const skip = spawnSync("lune", ["--version"]).status === 0 ? false : "lune isn't installed";

async function listening(port) {
	for (const deadline = Date.now() + 15_000; Date.now() < deadline; ) {
		const open = await new Promise((resolve) => {
			const socket = connect(port, "127.0.0.1", () => resolve(true));
			socket.once("error", () => resolve(false));
			socket.once("connect", () => socket.destroy());
		});
		if (open) return;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	assert.fail("the runner's server never listened");
}

/** Runs the runner with `args` against one simulated window. `onLine` sees each line it prints. */
async function live(t, args, { name = "TartLiveFixture.rbxl", onLine, broken } = {}) {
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
	const read = (chunk) => {
		output += chunk;
		for (const line of String(chunk).split("\n")) onLine?.(line, box);
	};
	runner.stdout.on("data", read);
	runner.stderr.on("data", read);
	const exited = new Promise((resolve) => runner.once("close", resolve));

	await listening(box.port);
	const setup = { root, port: String(box.port), token, sockets: true, patience: 20, broken, windows: [{ name, placeId: 0 }] };
	studio = spawn("lune", ["run", "tests/sim/Studio", JSON.stringify(setup)], { cwd: root });
	// The plugin's own warnings say why a connection dropped, such as this machine being out of ports.
	let warnings = "";
	studio.stdout.on("data", (chunk) => (warnings += String(chunk).split("\n").filter((line) => line.includes('"warn"')).join("\n")));
	const code = await exited;
	const results = Object.fromEntries([...output.matchAll(/^(pass|FAIL|skip) {2}([\w-]+(?: \w+)*) {2,}(.*)$/gm)].map(([, status, check, value]) => [check, { status, value }]));
	return { code, output: `${output}\n${warnings}`, results };
}

const statuses = (results) => Object.fromEntries(Object.entries(results).map(([name, { status }]) => [name, status]));

describe("the live runner", { concurrency: 4 }, () => {
// The sim can't mount a story, has no second plugin, and has no frames worth timing.
const UNDO_CHECKS = ["facts", "step", "read", "rollback", "whole", "waited", "overlap", "redo", "late", "try-scripts"].map((name) => `undo-${name}`);

test("the undo checks pass where the history works as measured", { skip }, async (t) => {
	const { output, results } = await live(t, ["--only", UNDO_CHECKS.join(",")]);
	assert.deepEqual(statuses(results), Object.fromEntries([...UNDO_CHECKS, "clean after the run"].map((name) => [name, "pass"])), output);
});

test("the undo checks notice a history that keeps a step for a read", { skip }, async (t) => {
	const { output, results } = await live(t, ["--only", "undo-facts,undo-read"], { broken: ["empty recordings leave a step"] });
	assert.equal(results["undo-facts"].status, "FAIL", output);
	assert.match(output, /CHANGE +emptyLeavesStep: true, not false -> reads would fill/);
	assert.equal(results["undo-read"].status, "FAIL", output);
});

test("the live runner checks edit and a solo test, starts it as often as asked, and leaves nothing running", { skip }, async (t) => {
	const only = "nested-prints,list-5000,log-bad-byte,message-context,both-answer,module-state,game-errors,remote-functions,"
		+ "profile-counts,candidate-swap,captured-arguments,big-string,shared-ctx,timeout,cancel-story,settle-in-test,cancel-plugin-vm,cancel-game-vm,cancel-by-agent,paused,player-view,stop-is-true,boot-order-server,boot-order-client";
	const { code, output, results } = await live(t, ["--starts", "3", "--rounds", "50", "--only", only]);
	assert.deepEqual(statuses(results), {
		...Object.fromEntries(only.split(",").map((name) => [name, "pass"])),
		// The sim has none of what these need.
		"profile-counts": "FAIL",
		"captured-arguments": "FAIL",
		"player-view": "FAIL",
		"clean after the run": "pass",
	}, output);
	assert.match(results["stop-is-true"].value, /^3 stops, 0 with links left/);
	assert.match(results["clean after the run"].value, /^0 playtest links/);
	assert.equal(code, 1);
});

test("a check that throws fails on its own, and the playtest still ends", { skip }, async (t) => {
	// The sim has no QueryDescendants and no Named remote.
	const { code, output, results } = await live(t, ["--only", "query-descendants,both-answer"]);
	assert.deepEqual(statuses(results), { "query-descendants": "FAIL", "both-answer": "pass", "clean after solo": "pass", "clean after the run": "pass" }, output);
	assert.equal(code, 1);
});

test("two clients are told apart, and a test started by hand is found and stopped", { skip }, async (t) => {
	let pressed;
	const { code, output, results } = await live(t, ["--only", "two,by-hand"], {
		onLine(line, box) {
			if (!/Press Play/.test(line)) return;
			pressed = (async () => {
				const person = startClient(box);
				await person.initialize();
				await person.execute({ code: 'return await tart.hands({ press: "play" });' });
				await person.stop();
			})();
		},
	});
	await pressed;
	assert.deepEqual(statuses(results), {
		"swap-two": "pass",
		"facts-two": "pass",
		"two-sockets": "pass",
		"window-cut": "pass",
		"bridge-killed": "pass",
		"two-leaves-nothing": "pass",
		"two-attach": "pass",
		"two-named": "pass",
		"two-reach": "pass",
		// The sim has nothing to take a picture of.
		"two-views": "FAIL",
		"two-stop": "skip",
		"hand-started": "pass",
		"clean after the run": "pass",
	}, output);
	assert.match(results["hand-started"].value, /started outside Tart/);
	assert.equal(code, 1);
});

const statusOf = async (t, only, broken) => {
	const { output, results } = await live(t, ["--only", only.join(","), "--starts", "1"], { broken });
	const found = statuses(results);
	return { output, found: Object.fromEntries(only.map((name) => [name, found[name]])) };
};
const all = (names, status) => Object.fromEntries(names.map((name) => [name, status]));

const CONNECTIONS = [
	"other-plugins", "refused-stream", "big-code", "big-frame", "long-code-in-test", "touch", "own-sockets", "cancel-nested", "socket-cut", "slots-full", "solo-leaves-nothing",
	"remotes-both-ways", "logpoints-gone", "swap-one", "swap-two", "two-sockets", "window-cut", "bridge-killed", "two-leaves-nothing",
];

test("the connection and engine checks pass against a Studio that works", { skip }, async (t) => {
	const { output, found } = await statusOf(t, CONNECTIONS);
	assert.deepEqual(found, all(CONNECTIONS, "pass"), output);
});

// Each check meets a Studio broken in the one way it is there to notice.
for (const [broken, only] of [
	[["errors name the URL", "taps press nothing", "the server can't cancel", "runs a call again"], ["refused-stream", "touch", "cancel-nested", "socket-cut"]],
	[["no own sockets", "streams are taken"], ["other-plugins", "own-sockets", "slots-full", "solo-leaves-nothing", "two-sockets", "two-leaves-nothing"]],
	[["clients get no logpoints", "breakpoints stay", "Source comes back changed"], ["remotes-both-ways", "logpoints-gone", "swap-one", "swap-two"]],
	[["clients trade places", "runs a call again"], ["window-cut", "bridge-killed"]],
]) {
	test(`checks fail in a Studio where ${broken.join(", ")}`, { skip }, async (t) => {
		const { output, found } = await statusOf(t, only, broken);
		assert.deepEqual(found, all(only, "FAIL"), output);
	});
}

test("a Studio that can't take a large frame still gets large code", { skip }, async (t) => {
	const { output, found } = await statusOf(t, ["big-code"], ["drops on 9 MB"]);
	assert.deepEqual(found, { "big-code": "pass" }, output);
});

test("a Studio that loses what the server sends in one frame fails, and one that loses more is only measured", { skip }, async (t) => {
	const run = (broken) => statusOf(t, ["big-frame"], [broken]);
	const small = await run("drops on 4 MB");
	assert.deepEqual(small.found, { "big-frame": "FAIL" }, small.output);
	const large = await run("drops on 9 MB");
	assert.deepEqual(large.found, { "big-frame": "pass" }, large.output);
	assert.match(large.output, /8 MB: answered.*9 MB: no answer/);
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

test("--bench times every job and still ends the playtest", { skip }, async (t) => {
	const { code, output } = await live(t, ["--bench", "--rounds", "20"]);
	assert.match(output, /server: run_luau +[\d.]+ \/ [\d.]+ ms, \d+ ch/);
	assert.match(output, /3-second timeline +3\d\d\d\.\d ms, \d+ ch/);
	assert.match(output, /playtest stop, really gone +[\d.]+ ms/);
	assert.match(output, /capture_view, 2 views +failed/);
	assert.match(output, /pass {2}clean {2}0 playtest links/);
	assert.equal(code, 0);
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

// Kept to what the sim models; tests/Contract.spec.luau holds the other stand-in to the rest.
const SIM_STANDS_FOR = [
	"bootOrder", "clientRequest", "deferOrder", "deferSelf", "editModeDuringSolo", "editModeDuringTwoClients", "eventOrder", "httpBody1024KB",
	"httpBodyOver1024KB", "jsonGap", "jsonInfinity", "jsonMixedTable", "linkArrival", "linkCountSolo", "linkCountTwoClients", "linkLoss",
	"logHistoryAtOnce", "printAfterDefer", "printAfterTwoFrames", "printBeforeYield", "printOrder", "streamClients",
];

test("the simulated Studio answers as the real one did", { skip }, async (t) => {
	const saved = join(mkdtempSync(join(tmpdir(), "tart-facts-")), "facts.json");
	const { output } = await live(t, ["--only", "facts-edit,facts-solo,facts-two", "--record", saved]);
	const [real, simulated] = [readFacts(), readFacts(saved)];
	const unknown = SIM_STANDS_FOR.filter((name) => real[name] === NOT_RECORDED);
	for (const name of SIM_STANDS_FOR) {
		assert.equal(simulated[name].studio, "simulated", `the sim didn't answer ${name}\n${output}`);
		if (!unknown.includes(name)) assert.equal(simulated[name].answer, real[name].answer, name);
	}
	console.log(`sim contract: ${SIM_STANDS_FOR.length - unknown.length} facts match Studio; not recorded, so unproven: ${unknown.join(", ") || "none"}`);
	if (unknown.length > 0) t.diagnostic(`simulated answers: ${unknown.map((name) => `${name}=${simulated[name].answer}`).join("; ")}`);
});
});
