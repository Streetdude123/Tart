import assert from "node:assert/strict";
import { createServer } from "node:net";
import test from "node:test";
import { connectPlugin, pluginTools, sandbox, startClient } from "./harness.mjs";

/** Characters every agent pays in every session: the tool list plus the server's instructions. */
const UPFRONT_BUDGET = 2_800;

async function withServer(t, options) {
	const box = await sandbox();
	const client = startClient(box, options);
	t.after(async () => {
		await client.stop();
		box.remove();
	});
	return { box, client, welcome: await client.initialize() };
}

const textOf = (result) => result.content.map((block) => block.text ?? "").join("\n");
const listBytes = async (client) => JSON.stringify((await client.request("tools/list")).tools);

test("the up-front text stays under budget and names every tool", async (t) => {
	const { client, welcome } = await withServer(t);
	const { tools } = await client.request("tools/list");
	const size = JSON.stringify(tools).length + welcome.instructions.length;
	assert.ok(size <= UPFRONT_BUDGET, `up-front text is ${size} characters, over the ${UPFRONT_BUDGET} budget`);
	for (const { name, tags } of pluginTools) {
		assert.equal(tools[0].description.includes(name), !tags?.internal, name);
	}
});

for (const mode of ["code", "hybrid"]) {
	test(`the tool list keeps its bytes whatever connects (${mode})`, async (t) => {
		const { box, client } = await withServer(t, { env: { GIZMO_MODE: mode } });
		const first = await listBytes(client);
		const same = async (when) => assert.equal(await listBytes(client), first, when);

		const edit = await connectPlugin(box);
		await same("a place connected");
		const peer = await connectPlugin(box, { role: "server", linkId: edit.sessionId, alsoClient: true });
		await same("a playtest started");
		await peer.close();
		const older = await connectPlugin(box, { placeName: "Older Plugin", tools: pluginTools.slice(0, 5) });
		await same("a second place with an older plugin connected");
		const newer = { name: "future_tool", description: "Not in the snapshot.", inputSchema: { type: "object" } };
		await connectPlugin(box, { placeName: "Newer Plugin", tools: [...pluginTools, newer] });
		await same("a third place with a newer plugin connected");
		await edit.close();
		await older.close();
		await same("two places closed");
		assert.deepEqual(client.notifications.map((message) => message.method), []);
	});
}

test("the tool list doesn't wait for the bridge", { timeout: 10_000 }, async (t) => {
	const box = await sandbox();
	const sockets = [];
	const silent = createServer((socket) => sockets.push(socket.on("error", () => {}))).listen(box.port, "127.0.0.1");
	const client = startClient(box);
	t.after(async () => {
		await client.stop();
		for (const socket of sockets) socket.destroy();
		silent.close();
		box.remove();
	});
	await client.initialize();
	assert.equal((await client.request("tools/list")).tools[0].name, "execute");
});

test("places are found through gizmo.places(), by name, and in errors", async (t) => {
	const { box, client } = await withServer(t);
	const answer = (place) => () => ({ content: [{ type: "text", text: `from ${place}` }] });
	const run = async (code) => textOf(await client.execute({ code }));

	await connectPlugin(box, { placeName: "My Game", onCall: answer("My Game") });
	assert.equal(await run("return await gizmo.places();"), '["My Game"]');
	assert.equal(await run('return gizmo.place("My Game").get_tree({});'), "from My Game");
	assert.match(await run('return gizmo.place("Other").get_tree({});'), /No open place "Other"\. Open: My Game\./);

	await connectPlugin(box, { placeName: "Test Arena", onCall: answer("Test Arena") });
	assert.equal(await run("return await gizmo.places();"), '["My_Game","Test_Arena"]');
	assert.equal(await run('return gizmo.place("Test Arena").get_tree({});'), "from Test Arena");
	assert.match(await run("return gizmo.get_tree({});"), /Several places are open: My_Game, Test_Arena\. Use gizmo\.place\("My_Game"\)\.get_tree/);
	assert.match(await run('return gizmo.place("My Game").libs();'), /"place":"My Game"/);
});

test("a call waits for a Studio that is reconnecting, then says plainly that none is there", async (t) => {
	const { box, client } = await withServer(t);
	const early = client.execute({ code: "return gizmo.get_tree({});" });
	await new Promise((resolve) => setTimeout(resolve, 300));
	const studio = await connectPlugin(box, { onCall: () => ({ content: [{ type: "text", text: "tree" }] }) });
	assert.equal(textOf(await early), "tree");

	await studio.close();
	const alone = await client.execute({ code: "return gizmo.get_tree({});" });
	assert.equal(alone.isError, true);
	assert.match(textOf(alone), /No Roblox Studio place is connected/);
	assert.match(textOf(await client.execute({ code: 'return gizmo.help("get_tree");' })), /gizmo\.get_tree\(\{/);
});

test("a tool the connected plugin is too old to have says so", async (t) => {
	const { box, client } = await withServer(t);
	await connectPlugin(box, { tools: pluginTools.filter((tool) => tool.name !== "capture_view") });
	assert.match(textOf(await client.execute({ code: "return gizmo.capture_view();" })), /too old to have capture_view/);
});

test("a query comes back as data, reads a running playtest, and skips the wait for output", async (t) => {
	const { box, client } = await withServer(t);
	const edit = await connectPlugin(box);
	const peer = await connectPlugin(box, {
		role: "server",
		linkId: edit.sessionId,
		onCall: () => ({ structuredContent: { ok: true, value: { total: 3, counts: { Part: 3 } }, logs: [] } }),
	});
	const result = await client.execute({ code: 'return (await gizmo.query({ class: "Part", count: true, context: "server" })).data.counts;' });
	assert.equal(textOf(result), '{"Part":3}');
	assert.equal(peer.calls[0].arguments._quiet, true);
	assert.equal(edit.calls.length, 0);
});

test("the plugin is told how large a message this server takes", async (t) => {
	const { box } = await withServer(t, { env: { GIZMO_MAX_MESSAGE_MB: "20" } });
	assert.equal((await connectPlugin(box)).welcome.maxMessageBytes, 20 * 1024 * 1024);
});
