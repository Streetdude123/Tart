// The plugin's real playtest code, in simulated Studio windows, against the real bridge.
import { describe, it, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

process.env.TART_HOME = mkdtempSync(join(tmpdir(), "tart-sim-"));
process.env.TART_GIT = "off";

const { config } = await import("../dist/config.js");
const { loadOrCreateToken } = await import("../dist/auth.js");
const { Manifest } = await import("../dist/manifest.js");
const { SessionRegistry } = await import("../dist/bridge/registry.js");
const { localService } = await import("../dist/mcp.js");
const { startBridge } = await import("../dist/bridge/server.js");
const { breakModeNote, studioSettings } = await import("../dist/studio-settings.js");

studioSettings.breakMode = async () => "never";
/** What follows an error whose variables nobody asked for. */
const HINT = process.platform === "win32" ? "\nplaytest's variables: true shows its variables" : "";

const root = fileURLToPath(new URL("../..", import.meta.url)).replace(/\\/g, "/").replace(/\/$/, "");
const skip = spawnSync("lune", ["--version"]).status === 0 ? false : "lune isn't installed";

async function until(what, check, ms = 10_000) {
	const deadline = Date.now() + ms;
	while (!check()) {
		if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}

async function openStudio(t, windows, { sockets: ownSockets = true } = {}) {
	config.port = 0;
	const registry = new SessionRegistry(new Manifest());
	const service = localService(registry);
	const bridge = await startBridge(registry, service);
	const setup = { root, port: String(bridge.address().port), token: loadOrCreateToken(), sockets: ownSockets, windows };
	const studio = spawn("lune", ["run", "tests/sim/Studio", JSON.stringify(setup)], { cwd: root });
	const warnings = [];
	const sockets = new Map();
	bridge.on("connection", (socket, { url }) => sockets.set(url, socket));
	let errors = "";
	createInterface({ input: studio.stdout }).on("line", (line) => {
		try {
			const event = JSON.parse(line);
			if (event.event === "warn") warnings.push(event);
			else sockets.get(event.socket)?.terminate();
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
	return { registry, service, sessions, call, warnings, bridge, own: () => new Map([...sockets].filter(([path]) => path.startsWith("/playtest/"))), dropEdit: () => sockets.get("/?socket=1").terminate() };
}

const attached = (session) => (session.peers.server ? 1 : 0) + session.peers.clients.length;
const openLinks = async (call) => Number((await call(0, "hands", { press: "count links" })).text);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Each test is its own Studio and server, and most of its time is spent waiting. */
const together = { skip, concurrency: 12 };

const server = (code, at = 0) => ({ at, context: "server", code });
const client = (code, player = 1, at = 0) => ({ at, context: "client", player, code });

describe("simulated Studios", { concurrency: 3 }, () => {
	for (const sockets of [true, false]) {
		describe(sockets ? "with a socket for each DataModel" : "when Studio refuses them a socket", together, () => {
			it("the reply that ends a playtest says what its game threw, and only that", async (t) => {
				const { call } = await openStudio(t, [{ name: "a.rbxl", placeId: 0 }], { sockets });
				const logs = (context, entries, says) => call(0, "logs", { context, entries, says });
				const stack = (path) => [["info", "Stack Begin"], ["info", `Script '${path}', Line 9`], ["info", "Stack End"]];
				const stop = () => call(0, "playtest", { action: "stop" });

				await call(0, "playtest", { action: "start" });
				await logs("server", [["print", "hello"], ["error", "Failed to load sound"], ["error", "user_Other.rbxmx.Main:3: noise"],
					["error", "oops"], ...stack("cloud_12.Main"), ["error", "ServerScriptService.Old:1: before this test", 3600]]);
				assert.deepEqual(await stop(), { text: "Playtest stopped. Studio is back in Edit mode.", isError: false });

				await call(0, "playtest", { action: "start" });
				await logs("client", [["error", "Players.P.PlayerScripts.Hud:4: late"]]);
				await logs("server", [["error", "ServerScriptService.Shop:12: boom"], ...stack("ServerScriptService.Shop"), ["error", "ServerScriptService.Shop:12: boom"],
					["error", "bare"], ...stack("ServerScriptService.Bare"), ["error", "ServerScriptService.Seen:1: seen"]], "[error] ServerScriptService.Seen:1: seen");
				const { text, isError } = await stop();
				const [stopped, ...lines] = text.split("\n");
				assert.deepEqual([stopped, isError], ["Playtest stopped. Studio is back in Edit mode.", false]);
				assert.ok(text.endsWith(HINT), text);
				assert.match(lines.join("\n").replace(HINT.slice(1), "").trimEnd(), /^game errors: (3 on the server, 1 on client 1; first: ServerScriptService\.Shop:12: boom|1 on client 1, 3 on the server; first: Players\.P\.PlayerScripts\.Hud:4: late)$/);

				await call(0, "playtest", { action: "start" });
				await logs("server", [["error", "bare"], ...stack("ServerScriptService.Bare")]);
				await pause(150);
				assert.match((await call(0, "playtest", { action: "status" })).text.replace(HINT, ""), /clients?\.\ngame errors: 1 on the server: bare \(at ServerScriptService\.Bare:9\)$/);
				await stop();
			});

			it("a playtest keeps its identity and age across a lost edit connection", async (t) => {
				const { registry, sessions, call, dropEdit } = await openStudio(t, [{ name: "a.rbxl", placeId: 0 }], { sockets });
				await call(0, "playtest", { action: "start", players: 2 });
				const { id } = sessions[0].test;
					let window = sessions[0];
				for (const drop of [() => dropEdit(), () => window.closeSocket()]) {
					const gone = window;
					drop();
					await until("the window to return", () => ![undefined, gone].includes(registry.get(gone.sessionId)));
					window = registry.get(gone.sessionId);
					await until("its playtest to return", () => attached(window) === 3);
					assert.equal(window.test.id, id);
				}
				assert.match(window.test.describe(), /^[5-9]s old, 2 clients$/);
				const tool = registry.list().find((entry) => entry.tool.name === "playtest");
				assert.equal((await tool.session.call("playtest", { action: "stop" })).isError, undefined);
				assert.equal(window.test.live, false);
			});

			it("a timeline shares ctx across every context", async (t) => {
				const { call } = await openStudio(t, [{ name: "a.rbxl", placeId: 0 }], { sockets });
				await call(0, "playtest", { action: "start", players: 2 });
				const run = await call(0, "run_timeline", {
					duration: 0.5,
					events: [
						server("ctx.got = ctx:Await('hit', 3)"),
						server("for i = 1, 60 do ctx:Note('line ' .. i) end"),
						client("task.wait(0.2) ctx.hit = 7", 2),
					],
					assertion: "return ctx.got == 7",
				});
				assert.match(run.text, /^PASS -- assertion passed\nreused the open playtest \(\d+s old, 2 clients\)/);
				assert.match(run.text, /ctx:\n  got = 7\n  hit = 7\nnotes and output:\n  \[server\] line 1\n/);
				assert.doesNotMatch(run.text, /writes/);

				const cut = await call(0, "run_timeline", { duration: 0, events: [server("task.wait(1)")] });
				assert.match(cut.text, /1 event\(s\) still running at the end/);

				const short = await call(0, "run_timeline", { events: [client("return", 3)] });
				assert.match(short.text, /this playtest has no client 3; open: client 1, 2/);
				assert.equal(short.isError, true);
			});
		});
	}

	describe("either way", together, () => {
		it("a playtest attaches to the window that started it, whichever connected last", async (t) => {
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

		it("a start Studio refuses fails at once", async (t) => {
			const { call } = await openStudio(t, [{ name: "a.rbxl", placeId: 0 }]);
			await call(0, "hands", { press: "refuse" });
			const start = await call(0, "playtest", { action: "start", players: 2 });
			assert.match(start.text, /couldn't start the playtest: .*a test is already running/);
			assert.equal(start.isError, true);
		});

		it("a timeline starts and stops its own multiplayer test, and a failure keeps the write log", async (t) => {
			const { sessions, call } = await openStudio(t, [{ name: "a.rbxl", placeId: 0 }]);
			const run = await call(0, "run_timeline", {
				duration: 0.5,
				events: [server("ctx.a = 1 ctx.a = 2 error('boom')"), client("ctx.b = ctx:Await('a')", 2, 0.1)],
			});
			assert.match(run.text, /^FAIL -- server failed\nctx:/);
			assert.match(run.text, /writes: \+0\.00s server a x2, \+\d\.\d\ds client 2 b/);
			assert.match(run.text, /\[server\] event at 0s failed: .*boom/);
			assert.equal(attached(sessions[0]), 0);
		});

		it("a solo test a person started and stopped leaves nothing behind", async (t) => {
			const { sessions, call } = await openStudio(t, [{ name: "Place1", placeId: 0 }]);
			await call(0, "hands", { press: "play" });
			await until("the test to attach", () => attached(sessions[0]) === 2);
			const { test } = sessions[0];
			await call(0, "hands", { press: "stop" });
			await until("its links to go", () => !test.live);
			assert.equal((await call(0, "playtest", { action: "status" })).text, "No playtest is attached to this window.");
			assert.equal((await call(0, "playtest", { action: "start" })).isError, false);
		});

		it("hand-started tests join the window that linked them, even with one place open twice", async (t) => {
			const { sessions, call } = await openStudio(t, [{ name: "One", placeId: 77 }, { name: "Two", placeId: 77 }]);
			await call(0, "hands", { press: "play" });
			await until("the solo test to attach", () => attached(sessions[0]) === 2);
			await call(1, "hands", { press: "multiplayer", players: 3 });
			await until("the multiplayer test to attach", () => attached(sessions[1]) === 4);
			assert.equal(attached(sessions[0]), 2);
			const { test } = sessions[1];
			await call(1, "hands", { press: "stop" });
			await call(1, "hands", { press: "multiplayer", players: 1 });
			// The first one's own DataModels go one by one meanwhile, so a count alone would mean either.
			await until("the next test to replace it", () => sessions[1].test !== test && sessions[1].peers.server && attached(sessions[1]) === 2);
		});

		it("each DataModel has a socket of its own, and Studio's numbers", async (t) => {
			const { bridge, sessions, call } = await openStudio(t, [{ name: "a.rbxl", placeId: 0 }]);
			await call(0, "playtest", { action: "start", players: 8 });
			assert.equal(attached(sessions[0]), 9);
			await until("their sockets", () => bridge.clients.size === 10);
			// Studio linked player 8 first, and client 1 is player 1 all the same.
			const players = [1, 2, 3, 4, 5, 6, 7, 8];
			const replies = await Promise.all(players.map((player) => call(0, "reply", { context: "client", player })));
			assert.deepEqual(replies.map((reply) => reply.text), players.map((player) => `player ${player}`));
		});

		it("a test is over when its last link is lost, not before", async (t) => {
			const { sessions, call } = await openStudio(t, [{ name: "a.rbxl", placeId: 0 }]);
			await call(0, "playtest", { action: "start", players: 2 });
			assert.equal(await openLinks(call), 3);
			assert.match((await call(0, "playtest", { action: "status" })).text, /^Running: \d+s old, 2 clients\.$/);
			assert.match((await call(0, "playtest", { action: "stop" })).text, /^Playtest stopped/);
			assert.equal(await openLinks(call), 0);
			assert.equal(attached(sessions[0]), 0);

			// One a person ends is asked about while its links are still going.
			await call(0, "playtest", { action: "start", players: 2 });
			await call(0, "hands", { press: "stop" });
			await sessions[0].test.until(() => sessions[0].test.closing, 5_000);
			assert.equal((await call(0, "playtest", { action: "status" })).text, "No playtest is attached to this window.");
			assert.equal(await openLinks(call), 0);
		});

		it("a player who leaves takes their calls with them at once, and nobody else's", async (t) => {
			const { registry, service, dropEdit, sessions, call } = await openStudio(t, [{ name: "a.rbxl", placeId: 0 }]);
			await call(0, "playtest", { action: "start", players: 3 });
			const slow = (player) => call(0, "reply", { context: "client", player, wait: 1 });
			let isOver = false;
			const leaving = slow(2);
			const staying = slow(3).finally(() => (isOver = true));
			await pause(200);
			await call(0, "hands", { press: "leave", player: 2 });
			const lost = await leaving;
			assert.equal(lost.isError, true);
			assert.equal(isOver, false, "it waited as long as the one who stayed");
			assert.equal((await staying).text, "player 3");
			assert.equal(attached(sessions[0]), 3);
			assert.equal((await call(0, "reply", { context: "client", player: 3 })).text, "player 3");
			assert.equal((await call(0, "reply", { context: "client", player: 2 })).text, "client 2 left this playtest; open: client 1, 3");
			// The window tells its next connection who is who.
			dropEdit();
			await until("the drop", () => registry.get(sessions[0].sessionId) !== sessions[0]);
			await until("the window", () => registry.get(sessions[0].sessionId));
			const name = registry.list().find(({ tool }) => tool.name === "reply").exposedName;
			const after = await Promise.all([3, 2, undefined].map((player) => service.call(name, { context: "client", player })));
			assert.deepEqual(after.map(({ content }) => content[0].text), ["player 3", "client 2 left this playtest; open: client 1, 3", "player 1"]);
		});

		it("a reply over 4 MB arrives whole, and a DataModel that hangs holds up nobody", async (t) => {
			const { call } = await openStudio(t, [{ name: "a.rbxl", placeId: 0 }]);
			await call(0, "playtest", { action: "start", players: 2 });
			await call(0, "hands", { press: "freeze", player: 2 });
			let answered = false;
			call(0, "reply", { context: "client", player: 2 }).then(() => (answered = true), () => {});
			const [big, small] = await Promise.all([
				call(0, "reply", { context: "server", bytes: 9_000_000 }),
				call(0, "reply", { context: "client", player: 1 }),
			]);
			assert.ok(big.text === "é".repeat(4_500_000), `${big.text.length} characters: ${big.text.slice(0, 200)}`);
			assert.equal(small.text, "player 1");
			assert.equal(answered, false);
		});

		it("a DataModel whose own socket drops goes on over its link, with the calls it was running", async (t) => {
			const { bridge, sessions, call, own } = await openStudio(t, [{ name: "a.rbxl", placeId: 0 }]);
			await call(0, "playtest", { action: "start", players: 2 });
			const answers = [0, 1, 2].map((player) => call(0, "reply", { context: player ? "client" : "server", player, wait: 0.5 }));
			await until("their moves", () => [...sessions[0].test.links].filter((link) => link.isCarried).length === 3);
			await pause(200);
			const dropped = Promise.all([...own().values()].map((socket) => once(socket, "close")));
			for (const socket of own().values()) socket.terminate();
			answers.push(call(0, "reply", { context: "server" }));
			await dropped;
			// Nothing has said hello over a link yet, and the playtest is still there.
			answers.push(call(0, "reply", { context: "client", player: 2 }));
			assert.deepEqual((await Promise.all(answers)).map(({ text }) => text), ["player 0", "player 1", "player 2", "player 0", "player 2"]);
			assert.equal(attached(sessions[0]), 3);
			assert.deepEqual([bridge.clients.size, own().size], [1, 3]);
			assert.match((await call(0, "playtest", { action: "stop" })).text, /^Playtest stopped/);
		});

		it("an address for a socket works once, and one nobody was given never does", async (t) => {
			const { sessions, call, own } = await openStudio(t, [{ name: "a.rbxl", placeId: 0 }]);
			await call(0, "playtest", { action: "start" });
			await until("their sockets", () => own().size === 2);
			for (const path of [...own().keys(), "/playtest/guessed"]) {
				const socket = new WebSocket(`ws://127.0.0.1:${sessions[0].links.port}${path}`);
				const outcome = await Promise.race([once(socket, "error"), once(socket, "open")]);
				socket.terminate();
				assert.match(String(outcome[0]?.message), /Unexpected server response: 401/);
			}
			assert.equal(attached(sessions[0]), 2);
		});

		it("a test a person started comes back with the window, and so do the calls it was running", async (t) => {
			const { registry, sessions, call, dropEdit } = await openStudio(t, [{ name: "a.rbxl", placeId: 0 }]);
			await call(0, "hands", { press: "multiplayer", players: 2 });
			await until("the test to attach", () => attached(sessions[0]) === 3);
			const { sessionId, peers } = sessions[0];
			// One finishes while nothing is connected, one after it is again.
			const asked = [[peers.server, 0.5], [peers.clients[0], 0.5], [peers.clients[1], 1.2], [sessions[0], 0.5]];
			const answers = asked.map(([session, wait]) => session.call("reply", { wait }).then((reply) => reply.content[0].text, String));
			await pause(400);
			dropEdit();
			const back = () => (registry.get(sessionId) === sessions[0] ? undefined : registry.get(sessionId));
			await until("it to come back", () => back() && attached(back()) === 3);
			const window = back();
			assert.match((await window.call("playtest", { action: "status" })).content[0].text, /2 clients, started outside Tart/);
			assert.deepEqual(await Promise.all(answers), ["player 0", "player 1", "player 2", "player 0"]);
			assert.equal((await window.peers.clients[0].call("reply", {})).content[0].text, "player 1");
			assert.equal((await window.call("playtest", { action: "stop" })).isError, undefined);
			assert.equal(window.test.live, false);
		});

		it("a call made while a window comes back goes to the player it names, and isn't told there is no playtest", async (t) => {
			const { registry, service, sessions, call, dropEdit } = await openStudio(t, [{ name: "a.rbxl", placeId: 0 }]);
			await call(0, "hands", { press: "multiplayer", players: 3 });
			await until("the test to attach", () => attached(sessions[0]) === 4);
			const [{ sessionId }] = sessions;
			await call(0, "hands", { press: "stall", player: 1, seconds: 0.6 });
			dropEdit();
			await until("the drop", () => registry.get(sessionId) !== sessions[0]);
			await until("the window", () => registry.get(sessionId));
			const asked = [];
			for (let round = 0; round < 15; round++) {
				for (const [player, context] of ["server", "client", "client", "client"].entries()) {
					asked.push(service.call("reply", { context, player }).then((reply) => [reply.content[0].text, `player ${player}`]));
				}
				await pause(5);
			}
			const answers = await Promise.all(asked);
			assert.deepEqual(answers.map(([got]) => got), answers.map(([, wanted]) => wanted));
		});

		it("an error on either side of a test is read when asked for and never holds it", async (t) => {
			const { sessions, call } = await openStudio(t, [{ name: "TartLiveFixture.rbxl", placeId: 0 }]);
			const hands = async (press, args) => (await call(0, "hands", { press, ...args })).text;
			const mode = async (wanted) => {
				for (let tries = 0; tries < 200 && (await hands("break mode")) !== wanted; tries++) await pause(10);
				assert.equal(await hands("break mode"), wanted);
			};
			assert.doesNotMatch((await call(0, "playtest", { action: "start", variables: true })).text, /No variables/);
			await mode("Unhandled");
			for (const player of [undefined, 1]) {
				assert.deepEqual(JSON.parse(await hands("throw", { player })), { isHeld: false, stops: 1, locals: "locals: hp = 7" });
			}
			await hands("stop");
			await until("its end", () => attached(sessions[0]) === 0);

			// Nobody listens in a test the person starts, so nothing of ours may be left for it.
			await hands("multiplayer", { players: 1 });
			await until("their test", () => attached(sessions[0]) === 2);
			assert.equal(await hands("break mode"), "Never");
			assert.equal(JSON.parse(await hands("throw", { player: 1 })).stops, 0);
			await call(0, "playtest", { action: "stop" });

			assert.match((await call(0, "playtest", { action: "start", players: 2, variables: true })).text, /are connected\. No variables: only tests with one player can show them\.$/);
			assert.equal(await hands("break mode"), "Never");
		});

		it("a breakpoint the person set holds a test Tart started", async (t) => {
			const { call } = await openStudio(t, [{ name: "a.rbxl", placeId: 0 }]);
			await call(0, "playtest", { action: "start", variables: true });
			for (let tries = 0; tries < 200 && (await call(0, "hands", { press: "break mode" })).text !== "Unhandled"; tries++) await pause(10);
			assert.equal(JSON.parse((await call(0, "hands", { press: "breakpoint", player: 1 })).text).isHeld, true);
			assert.equal((await call(0, "hands", { press: "break mode" })).text, "Never");
		});
	});
});

test("a dropped window is waited for until its plugin has dialled twice", () => {
	const source = readFileSync(join(root, "src/plugin/Bridge/init.luau"), "utf8");
	const seconds = (name) => Number(new RegExp(`^local ${name} = (\\d+)$`, "m").exec(source)[1]);
	const first = seconds("BACKOFF_START");
	assert.ok(first + Math.min(first * 2, seconds("BACKOFF_MAX")) < config.returnMs / 1000);
});

// By itself, since what it changes is everyone's.
describe("with a break mode of the person's own", { skip }, () => {
	it("the first window to connect puts back what a dead Studio left, and one that comes back in the middle of its test doesn't", async (t) => {
		breakModeNote.write();
		const { registry, sessions, call, dropEdit } = await openStudio(t, [{ name: "a.rbxl", placeId: 0 }]);
		await until("the note to go", () => !breakModeNote.read());
		await call(0, "playtest", { action: "start", variables: true });
		assert.ok(breakModeNote.read());
		const { sessionId } = sessions[0];
		dropEdit();
		await until("the window", () => ![undefined, sessions[0]].includes(registry.get(sessionId)));
		sessions[0] = registry.get(sessionId);
		await until("its test", () => attached(sessions[0]) === 2);
		await pause(200);
		assert.ok(breakModeNote.read());
		assert.equal((await call(0, "hands", { press: "break mode" })).text, "Unhandled");
		await call(0, "playtest", { action: "stop" });
		await until("the note to go", () => !breakModeNote.read());
		assert.equal((await call(0, "hands", { press: "break mode" })).text, "Never");
	});

	it("the debugger is left alone when the person breaks on errors, nobody can tell, or nobody asked", async (t) => {
		const never = studioSettings.breakMode;
		t.after(() => (studioSettings.breakMode = never));
		const { call } = await openStudio(t, ["a.rbxl", "b.rbxl", "c.rbxl"].map((name) => ({ name, placeId: 0 })));
		let asked = 0;
		for (const [window, [mode, variables, says]] of [["other", true, /No variables: Studio is set to break on errors\.$/], [undefined, true, /No variables: .*can't be read here\.$/], ["never", undefined, /are connected\.$/]].entries()) {
			studioSettings.breakMode = async () => (asked++, mode);
			assert.match((await call(window, "playtest", { action: "start", variables })).text, says);
			await pause(100);
			assert.equal((await call(window, "hands", { press: "break mode" })).text, "Never");
			assert.equal(JSON.parse((await call(window, "hands", { press: "throw", player: 1 })).text).stops, 0);
		}
		assert.equal(asked, 2);
	});
});
