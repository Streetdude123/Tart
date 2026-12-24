// The plugin's real playtest code, in simulated Studio windows, against the real bridge.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

process.env.GIZMO_HOME = mkdtempSync(join(tmpdir(), "gizmo-sim-"));

const { config } = await import("../dist/config.js");
const { loadOrCreateToken } = await import("../dist/auth.js");
const { Manifest } = await import("../dist/manifest.js");
const { SessionRegistry } = await import("../dist/bridge/registry.js");
const { localService } = await import("../dist/mcp.js");
const { startBridge } = await import("../dist/bridge/server.js");

const root = fileURLToPath(new URL("../..", import.meta.url)).replace(/\\/g, "/").replace(/\/$/, "");
const skip = spawnSync("lune", ["--version"]).status === 0 ? false : "lune isn't installed";

async function until(what, check, ms = 10_000) {
	const deadline = Date.now() + ms;
	while (!check()) {
		if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}

// Every simulated DataModel really lives in one process, so each connection says which one it stands for.
const processes = {
	pidOf: async ({ headers, url }) => Number(headers["x-sim-pid"] ?? new URL(url, "http://sim").searchParams.get("pid")),
	parentOf: async (pid) => (pid % 1000 === 0 ? 1 : Math.floor(pid / 1000) * 1000),
};
const unknown = { pidOf: async () => undefined, parentOf: async () => undefined };

async function openStudio(t, windows, table = processes) {
	config.port = 0;
	const registry = new SessionRegistry(new Manifest(), table);
	const service = localService(registry);
	const bridge = await startBridge(registry, service);
	const setup = { root, port: String(bridge.address().port), token: loadOrCreateToken(), windows };
	const studio = spawn("lune", ["run", "tests/sim/Studio", JSON.stringify(setup)], { cwd: root });
	const warnings = [];
	const sockets = new Map();
	const requests = new Map();
	bridge.options.server.on("request", (request) => {
		const pid = request.headers["x-sim-pid"];
		requests.set(pid, [...(requests.get(pid) ?? []), request]);
	});
	bridge.on("connection", (socket, { url }) => sockets.set(new URL(url, "http://sim").searchParams.get("socket"), socket));
	let errors = "";
	createInterface({ input: studio.stdout }).on("line", (line) => {
		try {
			const event = JSON.parse(line);
			if (event.event === "warn") warnings.push(event);
			else if (event.event === "died") for (const { socket } of requests.get(String(event.pid)) ?? []) socket.destroy();
			else sockets.get(String(event.socket))?.terminate();
		} catch {
			errors += `${line}\n`;
		}
	});
	studio.stderr.on("data", (chunk) => (errors += chunk));
	t.after(async () => {
		studio.kill();
		for (const client of bridge.clients) client.terminate();
		bridge.close();
		if (errors) console.error(errors);
	});
	await until("the windows to connect", () => new Set(registry.list().map((tool) => tool.session)).size === windows.length);
	const sessions = windows.map(({ name }) =>
		registry.list().find((tool) => tool.session.placeName === name.replace(/\.rbxlx?$/, "")).session);
	const call = async (index, tool, args) => {
		const { exposedName } = registry.list().find((entry) => entry.session === sessions[index] && entry.tool.name === tool);
		const result = await service.call(exposedName, args);
		return { text: result.content.map((block) => block.text).join("\n"), isError: result.isError === true };
	};
	return { registry, sessions, call, warnings, dropEdit: () => sockets.get("1").terminate() };
}

const attached = (session) => (session.peers.server ? 1 : 0) + session.peers.clients.length;

test("a playtest attaches to the window that started it, whichever connected last", { skip }, async (t) => {
	const { sessions, call } = await openStudio(t, [{ name: "a.rbxl", placeId: 0 }, { name: "b.rbxl", placeId: 0 }]);
	const [first, second] = await Promise.all([
		call(0, "playtest", { action: "start" }),
		call(1, "playtest", { action: "start", players: 2 }),
	]);
	assert.equal(first.text, "Playtest started. Server and 1 client(s) are connected.");
	assert.equal(second.text, "Playtest started. Server and 2 client(s) are connected.");
	assert.deepEqual(sessions.map(attached), [2, 3]);
	assert.notEqual(sessions[0].placeId, sessions[1].placeId);
});

test("stop ends a multiplayer test, and one a person started, before it says so", { skip }, async (t) => {
	const { sessions, call } = await openStudio(t, [{ name: "a.rbxl", placeId: 0 }]);
	await call(0, "playtest", { action: "start", players: 2 });
	assert.match((await call(0, "playtest", { action: "status" })).text, /^Running: \d+s old, 2 clients\.$/);
	assert.match((await call(0, "playtest", { action: "stop" })).text, /^Playtest stopped/);
	assert.equal(attached(sessions[0]), 0);
	assert.equal((await call(0, "playtest", { action: "status" })).text, "No playtest is attached to this window.");

	await call(0, "hands", { press: "multiplayer", players: 2 });
	await until("the hand-started test to attach", () => attached(sessions[0]) === 3);
	assert.match((await call(0, "playtest", { action: "status" })).text, /2 clients, started outside Gizmo/);
	assert.match((await call(0, "playtest", { action: "stop" })).text, /^Playtest stopped/);
	assert.equal(attached(sessions[0]), 0);
});

test("a solo test a person started and stopped leaves nothing behind", { skip }, async (t) => {
	const { sessions, call } = await openStudio(t, [{ name: "Place1", placeId: 0 }]);
	await call(0, "hands", { press: "play" });
	await until("the test to attach", () => attached(sessions[0]) === 2);
	await call(0, "hands", { press: "stop" });
	await new Promise((resolve) => setTimeout(resolve, 200));
	assert.equal((await call(0, "playtest", { action: "status" })).text, "No playtest is attached to this window.");
	assert.equal((await call(0, "playtest", { action: "start" })).isError, false);
});

test("hand-started tests join the window whose process they run in, even with one place open twice", { skip }, async (t) => {
	const { sessions, call } = await openStudio(t, [{ name: "One", placeId: 77 }, { name: "Two", placeId: 77 }]);
	await call(0, "hands", { press: "play" });
	await until("the solo test to attach", () => attached(sessions[0]) === 2);
	await call(1, "hands", { press: "multiplayer", players: 3 });
	await until("the multiplayer test to attach", () => attached(sessions[1]) === 4);
	assert.equal(attached(sessions[0]), 2);
	await call(1, "hands", { press: "stop" });
	await call(1, "hands", { press: "multiplayer", players: 1 });
	await until("the next test to replace it", () => attached(sessions[1]) === 2);
});

test("when nothing says which window owns a test, it's refused, unless Gizmo started it", { skip }, async (t) => {
	const { sessions, call, warnings } = await openStudio(t, [{ name: "a.rbxl", placeId: 0 }], unknown);
	await call(0, "hands", { press: "play" });
	await until("the refusal", () => warnings.length > 0);
	assert.match(warnings[0].text, /isn't attached: Gizmo couldn't tell which connected Studio window/);
	assert.equal(attached(sessions[0]), 0);
	await call(0, "hands", { press: "stop" });
	await new Promise((resolve) => setTimeout(resolve, 200));
	const start = await call(0, "playtest", { action: "start", players: 2 });
	assert.equal(start.text, "Playtest started. Server and 2 client(s) are connected.");
});

test("a playtest keeps its identity and age across a lost edit connection", { skip }, async (t) => {
	const { registry, sessions, call, dropEdit } = await openStudio(t, [{ name: "a.rbxl", placeId: 0 }]);
	await call(0, "playtest", { action: "start", players: 2 });
	const { id } = sessions[0].test;
	await new Promise((resolve) => setTimeout(resolve, 1100));
	let window = sessions[0];
	for (const drop of [() => dropEdit(), () => window.closeSocket()]) {
		const gone = window;
		drop();
		await until("the window to return", () => ![undefined, gone].includes(registry.get(gone.sessionId)));
		window = registry.get(gone.sessionId);
		await until("its playtest to return", () => attached(window) === 3);
		assert.equal(window.test.id, id);
	}
	assert.match(window.test.describe(), /^[1-9]\d*s old, 2 clients$/);
	const tool = registry.list().find((entry) => entry.tool.name === "playtest");
	assert.equal((await tool.session.call("playtest", { action: "stop" })).isError, undefined);
	assert.equal(window.test.live, false);
});

test("a start Studio refuses fails at once", { skip }, async (t) => {
	const { call } = await openStudio(t, [{ name: "a.rbxl", placeId: 0 }]);
	await call(0, "hands", { press: "refuse" });
	const start = await call(0, "playtest", { action: "start", players: 2 });
	assert.match(start.text, /couldn't start the playtest: .*a test is already running/);
	assert.equal(start.isError, true);
});

const server = (code, at = 0) => ({ at, context: "server", code });
const client = (code, player = 1, at = 0) => ({ at, context: "client", player, code });

test("a timeline shares ctx across every context, and Await costs no polling", { skip }, async (t) => {
	const { call } = await openStudio(t, [{ name: "a.rbxl", placeId: 0 }]);
	await call(0, "playtest", { action: "start", players: 2 });
	const before = Number((await call(0, "hands", {})).text);
	const run = await call(0, "run_timeline", {
		duration: 1.3,
		events: [
			server("ctx.got = ctx:Await('hit', 3)"),
			server("for i = 1, 20 do ctx:Note('line ' .. i) end"),
			client("task.wait(1) ctx.hit = 7", 2),
		],
		assertion: "return ctx.got == 7",
	});
	const spent = Number((await call(0, "hands", {})).text) - before;
	assert.match(run.text, /^PASS -- assertion passed\nreused the open playtest \(\d+s old, 2 clients\)/);
	assert.match(run.text, /ctx:\n  got = 7\n  hit = 7\nnotes and output:\n  \[server\] line 1\n/);
	assert.doesNotMatch(run.text, /writes/);
	assert.ok(spent <= 12, `${spent} HTTP requests`);
	console.log(`timeline: ${spent} HTTP requests`);

	const cut = await call(0, "run_timeline", { duration: 0, events: [server("task.wait(1)")] });
	assert.match(cut.text, /1 event\(s\) still running at the end/);

	const short = await call(0, "run_timeline", { events: [client("return", 3)] });
	assert.match(short.text, /needs the server and 3 client\(s\).*1 of 3 client\(s\) hasn't connected/);
	assert.equal(short.isError, true);
});

test("a timeline starts and stops its own multiplayer test, and a failure keeps the write log", { skip }, async (t) => {
	const { sessions, call } = await openStudio(t, [{ name: "a.rbxl", placeId: 0 }]);
	const run = await call(0, "run_timeline", {
		duration: 0,
		events: [server("ctx.a = 1 ctx.a = 2 error('boom')"), client("ctx.b = ctx:Await('a')", 2, 0.1)],
	});
	assert.match(run.text, /^FAIL -- server failed\nctx:/);
	assert.match(run.text, /writes: \+0\.00s server a x2, \+\d\.\d\ds client 2 b/);
	assert.match(run.text, /\[server\] event at 0s failed: .*boom/);
	assert.equal(attached(sessions[0]), 0);
});
