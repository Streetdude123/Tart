// Which Studio window a call reaches while windows open, close, drop and come back.

import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import WebSocket from "ws";

process.env.TART_HOME = mkdtempSync(join(tmpdir(), "tart-windows-"));
process.env.TART_GIT = "off";

const { connectPlugin, pluginTools, sandbox, serveHere, startClient, textOf, until, wait } = await import("./harness.mjs");
const { loadOrCreateToken } = await import("../dist/auth.js");
const { config } = await import("../dist/config.js");

// Long after the harness comes back from a drop.
config.returnMs = 1_500;

const openIn = (box) => (from, options = {}) =>
	connectPlugin(box, { onCall: () => ({ content: [{ type: "text", text: `from ${from}` }] }), ...options });

async function withServer(t, options) {
	const { box, call, execute } = await serveHere(t, options);
	const run = async (code) => textOf(await execute({ code }));
	const direct = async (name, args) => textOf(await call(name, args));
	return { run, direct, open: openIn(box) };
}

/** Each has a server of its own, and most of its time is spent waiting. */
describe("windows", { concurrency: true }, () => {
	test("a window keeps one handle whatever else opens or closes, and it works everywhere", async (t) => {
		const { run, open } = await withServer(t);
		const game = await open("game", { placeName: "My Game (v2) with a long name" });
		const [handle] = JSON.parse(await run("return tart.places();"));
		assert.equal(handle, `My_Game_v2_with_a_long_n_${game.sessionId.slice(-4)}`);
		const reach = () => run(`return tart.place("${handle}").get_tree({});`);
		assert.equal(await reach(), "from game");
		assert.equal(await run('return tart.place("My Game (v2) with a long name").get_tree({});'), "from game");

		const other = await open("other", { placeName: "Other" });
		assert.ok(JSON.parse(await run("return tart.places();")).includes(handle));
		assert.equal(await reach(), "from game");
		assert.equal(JSON.parse(await run(`return tart.place("${handle}").libs();`)).place, "My Game (v2) with a long name");
		assert.match(await run("return tart.get_tree({});"), /Several places are open: .*Use tart\.place\("\w+"\)\.get_tree\(/);
		assert.match(await run('return tart.place("Nowhere").get_tree({});'), /No open place "Nowhere"\. Open: /);

		await other.close();
		// A window hears of its own close before the server does.
		await until(async () => !(await run("return tart.places();")).includes("Other"));
		assert.deepEqual(JSON.parse(await run("return tart.places();")), [handle]);
		assert.equal(await reach(), "from game");
	});

	test("two unsaved windows share a place id but not a handle, and define compiles in the one named", async (t) => {
		const { run, open } = await withServer(t);
		const defined = { structuredContent: { ok: true, value: { exports: [] }, logs: [] } };
		const first = await open("first", { onCall: () => defined });
		const second = await open("second", { onCall: () => defined });
		const handles = JSON.parse(await run("return tart.places();"));
		assert.equal(new Set(handles).size, 2);
		const named = handles.find((handle) => handle.endsWith(second.sessionId.slice(-4)));
		await run(`return tart.place("${named}").define({ name: "Kit", source: "return {}" });`);
		assert.deepEqual([first.libs.size, second.libs.size], [0, 1]);
		assert.match(await run('return tart.define({ name: "Kit", source: "return {}" });'), /Several places are open/);
		assert.match(await run('return tart.place("Unsaved Place").get_tree({});'), /Several places are open/);
	});

	test("status says why the only window there is was refused, and nothing of it once another is open", async (t) => {
		const { box, execute } = await serveHere(t);
		const status = async () => textOf(await execute({ code: "return tart.status()" }));
		assert.match(await status(), /^No Roblox Studio place is connected[^]*its Tart panel has a status word/);
		const old = new WebSocket(`ws://127.0.0.1:${box.port}`);
		await once(old, "open");
		old.send(JSON.stringify({ id: 1, method: "session/hello", params: { token: loadOrCreateToken(), protocolVersion: 3 } }));
		await once(old, "message");
		const refused = await status();
		assert.match(refused, /a Studio window was refused: the plugin is version 3 and the server \d+: update both from the same clone/);
		assert.doesNotMatch(refused, /No Roblox Studio place|status word/);
		const window = await connectPlugin(box);
		assert.doesNotMatch(await status(), /refused/);
		await window.close();
		old.terminate();
		await until(async () => /status word/.test(await status()), "it to forget the window that closed");
	});

	test("hybrid mode's direct tools can name a place", async (t) => {
		const { direct, open } = await withServer(t, { hybrid: true });
		await open("game", { placeName: "My Game" });
		await open("other", { placeName: "Other" });
		const refused = await direct("run_luau", { code: "return 1" });
		const [, handle] = /Use place: "(My_Game_\w+)"/.exec(refused) ?? assert.fail(refused);
		assert.equal(await direct("run_luau", { code: "return 1", place: handle }), "from game");
		assert.equal(await direct("run_luau", { code: "return 1", place: "Other" }), "from other");
	});

	test("choosing a window costs no call to the bridge", async (t) => {
		const { codeModeService } = await import("../dist/codemode/service.js");
		const { withWindows } = await import("../dist/bridge/windows.js");
		const status = { name: "tart_status", inputSchema: { type: "object", properties: {} } };
		const window = { handle: "Game_ab12", name: "Game", placeId: "1", prefix: "" };
		const asked = [];
		const service = codeModeService({
			list: async () => (asked.push("list"), [withWindows(status, { open: [window], returning: [], settlesAt: 0 }), ...pluginTools]),
			call: async (name) => (asked.push(name), { content: [{ type: "text", text: "ok" }] }),
			onChanged: () => {},
			offChanged: () => {},
		});
		await service.call("execute", { code: 'await tart.places(); const game = tart.place("Game"); await game.get_tree({}); await game.get_tree({});' });
		assert.deepEqual(asked, ["list", "Game_ab12__get_tree", "Game_ab12__get_tree"]);
	});

	test("a call waits for the window that dropped, every time, and never goes to another one", async (t) => {
		const { run, open } = await withServer(t);
		const game = await open("game", { placeName: "My Game" });
		const [handle] = JSON.parse(await run("return tart.places();"));

		for (let round = 0; round < 2; round++) {
			const { back } = await game.drop();
			assert.equal(await run("return tart.get_tree({});"), "from game");
			await back;
		}
		const other = await open("other", { placeName: "Other" });
		const dropped = await game.drop();
		assert.equal(await run('return tart.place("Other").get_tree({});'), "from other");
		assert.match(await run("return tart.get_tree({});"), /Several places are open/);
		assert.equal(await run(`return tart.place("${handle}").get_tree({});`), "from game");
		await dropped.back;

		const again = await game.drop();
		assert.equal(JSON.parse(await run(`return tart.place("${handle}").libs();`)).place, "My Game");
		await again.back;
		await other.close();
		await game.close();
		const start = Date.now();
		assert.match(await run("return tart.get_tree({});"), process.platform === "win32" ? /No Roblox Studio place is connected\. Open one yourself with tart\.open\(file\)/ : /Ask the user to open the place/);
		assert.ok(Date.now() - start > 1_000, "it waited for the plugin's retries");
		const next = Date.now();
		assert.match(await run("return tart.get_tree({});"), /No Roblox Studio place is connected/);
		assert.ok(Date.now() - next < 500, "and didn't wait again for a window that is gone");
		assert.match(await run('return tart.help("get_tree");'), /tart\.get_tree\(\{/);
	});

	test("a call made before Studio's first connection waits for it", async (t) => {
		const { run, open } = await withServer(t);
		const early = run("return tart.get_tree({});");
		await wait(300);
		await open("game");
		assert.equal(await early, "from game");
	});
});

test("a drop is known even while closed places stay in the list", async (t) => {
	config.listOfflineTools = true;
	t.after(() => (config.listOfflineTools = false));
	const { run, open } = await withServer(t);
	const game = await open("game", { placeName: "My Game" });
	assert.equal(await run("return tart.get_tree({});"), "from game");
	const { back } = await game.drop();
	assert.equal(await run("return tart.get_tree({});"), "from game");
	await back;
});

test("a classic client's list says nothing of windows, and it isn't told of a change it can't see", async (t) => {
	const box = await sandbox();
	const client = startClient(box, { env: { TART_MODE: "classic", TART_LIST_OFFLINE: "1" } });
	t.after(async () => {
		await client.stop();
		box.remove();
	});
	await client.initialize();
	const game = await openIn(box)("game", { placeName: "My Game" });
	const { tools } = await client.request("tools/list");
	assert.ok(!JSON.stringify(tools).includes("tart/windows"));
	client.notifications.length = 0;
	const { back } = await game.drop();
	await back;
	await client.request("tools/list");
	assert.deepEqual(client.notifications, []);
});
