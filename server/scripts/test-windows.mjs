// Which Studio window a call reaches while windows open, close, drop and come back.

import assert from "node:assert/strict";
import test from "node:test";
import { connectPlugin, pluginTools, sandbox, startClient } from "./harness.mjs";

async function withServer(t, env = {}) {
	const box = await sandbox();
	const client = startClient(box, { env });
	t.after(async () => {
		await client.stop();
		box.remove();
	});
	await client.initialize();
	const textOf = (result) => result.content.map((block) => block.text ?? "").join("\n");
	const run = async (code) => textOf(await client.execute({ code }));
	const direct = async (name, args) => textOf(await client.request("tools/call", { name, arguments: args }));
	const open = (from, options = {}) =>
		connectPlugin(box, { onCall: () => ({ content: [{ type: "text", text: `from ${from}` }] }), ...options });
	return { box, client, run, direct, open };
}

test("a window keeps one handle whatever else opens or closes, and it works everywhere", async (t) => {
	const { run, open } = await withServer(t);
	const game = await open("game", { placeName: "My Game (v2) with a long name" });
	const [handle] = JSON.parse(await run("return gizmo.places();"));
	assert.equal(handle, `My_Game_v2_with_a_long_n_${game.sessionId.slice(-4)}`);
	const reach = () => run(`return gizmo.place("${handle}").get_tree({});`);
	assert.equal(await reach(), "from game");
	assert.equal(await run('return gizmo.place("My Game (v2) with a long name").get_tree({});'), "from game");

	const other = await open("other", { placeName: "Other" });
	assert.ok(JSON.parse(await run("return gizmo.places();")).includes(handle));
	assert.equal(await reach(), "from game");
	assert.equal(JSON.parse(await run(`return gizmo.place("${handle}").libs();`)).place, "My Game (v2) with a long name");
	assert.match(await run("return gizmo.get_tree({});"), /Several places are open: .*Use gizmo\.place\("\w+"\)\.get_tree\(/);
	assert.match(await run('return gizmo.place("Nowhere").get_tree({});'), /No open place "Nowhere"\. Open: /);

	await other.close();
	// A window hears of its own close before the server does.
	while ((await run("return gizmo.places();")).includes("Other")) await new Promise((resolve) => setTimeout(resolve, 20));
	assert.deepEqual(JSON.parse(await run("return gizmo.places();")), [handle]);
	assert.equal(await reach(), "from game");
});

test("two unsaved windows share a place id but not a handle, and define compiles in the one named", async (t) => {
	const { run, open } = await withServer(t);
	const defined = { structuredContent: { ok: true, value: { exports: [] }, logs: [] } };
	const first = await open("first", { onCall: () => defined });
	const second = await open("second", { onCall: () => defined });
	const handles = JSON.parse(await run("return gizmo.places();"));
	assert.equal(new Set(handles).size, 2);
	const named = handles.find((handle) => handle.endsWith(second.sessionId.slice(-4)));
	await run(`return gizmo.place("${named}").define({ name: "Kit", source: "return {}" });`);
	assert.deepEqual([first.libs.size, second.libs.size], [0, 1]);
	assert.match(await run('return gizmo.define({ name: "Kit", source: "return {}" });'), /Several places are open/);
	assert.match(await run('return gizmo.place("Unsaved Place").get_tree({});'), /Several places are open/);
});

test("hybrid mode's direct tools can name a place", async (t) => {
	const { direct, open } = await withServer(t, { GIZMO_MODE: "hybrid" });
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
	const status = { name: "gizmo_status", inputSchema: { type: "object", properties: {} } };
	const window = { handle: "Game_ab12", name: "Game", placeId: "1", prefix: "" };
	const asked = [];
	const service = codeModeService({
		list: async () => (asked.push("list"), [withWindows(status, { open: [window], returning: [], settlesAt: 0 }), ...pluginTools]),
		call: async (name) => (asked.push(name), { content: [{ type: "text", text: "ok" }] }),
		onChanged: () => {},
		offChanged: () => {},
	});
	await service.call("execute", { code: 'await gizmo.places(); const game = gizmo.place("Game"); await game.get_tree({}); await game.get_tree({});' });
	assert.deepEqual(asked, ["list", "Game_ab12__get_tree", "Game_ab12__get_tree"]);
});

test("a call waits for the window that dropped, every time, and never goes to another one", async (t) => {
	const { run, open } = await withServer(t);
	const game = await open("game", { placeName: "My Game" });
	const [handle] = JSON.parse(await run("return gizmo.places();"));

	for (let round = 0; round < 2; round++) {
		const { back } = await game.drop();
		assert.equal(await run("return gizmo.get_tree({});"), "from game");
		await back;
	}
	const other = await open("other", { placeName: "Other" });
	const dropped = await game.drop();
	assert.equal(await run('return gizmo.place("Other").get_tree({});'), "from other");
	assert.match(await run("return gizmo.get_tree({});"), /Several places are open/);
	assert.equal(await run(`return gizmo.place("${handle}").get_tree({});`), "from game");
	await dropped.back;

	const again = await game.drop();
	assert.equal(JSON.parse(await run(`return gizmo.place("${handle}").libs();`)).place, "My Game");
	await again.back;
	await other.close();
	await game.close();
	const start = Date.now();
	assert.match(await run("return gizmo.get_tree({});"), /No Roblox Studio place is connected/);
	assert.ok(Date.now() - start > 2_000, "it waited for the plugin's retries");
	const next = Date.now();
	assert.match(await run("return gizmo.get_tree({});"), /No Roblox Studio place is connected/);
	assert.ok(Date.now() - next < 500, "and didn't wait again for a window that is gone");
	assert.match(await run('return gizmo.help("get_tree");'), /gizmo\.get_tree\(\{/);
});

test("a drop is known even while closed places stay in the list", async (t) => {
	const { run, open } = await withServer(t, { GIZMO_LIST_OFFLINE: "1" });
	const game = await open("game", { placeName: "My Game" });
	assert.equal(await run("return gizmo.get_tree({});"), "from game");
	const { back } = await game.drop();
	assert.equal(await run("return gizmo.get_tree({});"), "from game");
	await back;
});

test("a call made before Studio's first connection waits for it", async (t) => {
	const { run, open } = await withServer(t);
	const early = run("return gizmo.get_tree({});");
	await new Promise((resolve) => setTimeout(resolve, 300));
	await open("game");
	assert.equal(await early, "from game");
});

test("a classic client's list says nothing of windows, and it isn't told of a change it can't see", async (t) => {
	const { client, open } = await withServer(t, { GIZMO_MODE: "classic", GIZMO_LIST_OFFLINE: "1" });
	const game = await open("game", { placeName: "My Game" });
	const { tools } = await client.request("tools/list");
	assert.ok(!JSON.stringify(tools).includes("gizmo/windows"));
	client.notifications.length = 0;
	const { back } = await game.drop();
	await back;
	await client.request("tools/list");
	assert.deepEqual(client.notifications, []);
});
