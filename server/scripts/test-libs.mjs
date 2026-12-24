import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import WebSocket from "ws";

process.env.TART_HOME = mkdtempSync(join(tmpdir(), "tart-libs-"));
process.env.TART_NO_DAEMON = "1";

const { config } = await import("../dist/config.js");
const { loadOrCreateToken } = await import("../dist/auth.js");
const { Session } = await import("../dist/bridge/session.js");
const { SessionRegistry } = await import("../dist/bridge/registry.js");
const { startBridge } = await import("../dist/bridge/server.js");
const { LibStore, defaultLibStore } = await import("../dist/libs.js");
const { localService } = await import("../dist/mcp.js");
const { openAsPeer } = await import("./harness.mjs");

// An environment port of 0 reads as unset, which would reach for a real Tart's port.
config.port = 0;

const tools = ["run_luau", "run_timeline", "timeline_part"].map(name => ({ name, description: name, inputSchema: { type: "object" } }));
const ok = { content: [{ type: "text", text: "ok" }] };

// Answers every tool call with `reply(params)` and records what it was sent.
function editSession(id, calls, reply) {
	let session;
	const send = raw => {
		const msg = JSON.parse(raw);
		if (msg.method !== "tool/call") return;
		calls.push(msg.params);
		queueMicrotask(() => session.handleReply({ jsonrpc: "2.0", id: msg.id, result: reply(msg.params) }));
	};
	session = new Session({ readyState: 1, OPEN: 1, send }, id, id, id, tools);
	return session;
}

test("a timeline part gets the libraries, which count as sent only once the plugin says so", { timeout: 5000 }, async t => {
	defaultLibStore.set("place", "Kit", "return {}");
	const calls = [];
	let synced = false;
	const registry = new SessionRegistry({ record() {}, all: () => new Map() });
	const service = localService(registry);
	registry.add(editSession("place", calls, () => (synced ? { ...ok, libsSynced: true } : ok)));

	const server = await startBridge(registry, service);
	const socket = await openAsPeer(registry, "place", server.address().port);
	t.after(() => {
		socket.terminate();
		server.close();
	});
	const ask = async (id, method, params) => {
		socket.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
		return JSON.parse((await once(socket, "message"))[0]).result;
	};
	await ask(1, "session/hello", {
		sessionId: "peer", role: "server",
	});
	const part = id => ask(id, "tool/invoke", { name: "timeline_part", arguments: { context: "plugin", events: [] } });

	await part(2);
	synced = true;
	await part(3);
	await part(4);
	assert.deepEqual(calls.map(call => Object.keys(call.arguments._libs ?? {})), [["Kit"], ["Kit"], []]);
});

// RunLuau.luau stores the libraries before it runs anything, so a snippet that errors has still taken them.
test("a failing snippet that took its libraries isn't sent them again, and a refused one is", async () => {
	defaultLibStore.set("fail", "Kit", "return {}");
	const calls = [];
	let acknowledges = true;
	const failed = { content: [{ type: "text", text: "error: nil index" }], isError: true };
	const registry = new SessionRegistry({ record() {}, all: () => new Map() });
	registry.add(editSession("fail", calls, ({ arguments: args }) => (acknowledges && args._libs ? { ...failed, libsSynced: true } : failed)));
	const service = localService(registry);
	const shipped = async () => {
		const reply = await service.call("run_luau", { code: "error('x')" });
		assert.equal(reply.libsSynced, undefined);
		return calls.splice(0).map(call => Object.keys(call.arguments._libs ?? {}));
	};
	assert.deepEqual(await shipped(), [["Kit"]]);
	assert.deepEqual(await shipped(), [[]]);
	acknowledges = false;
	defaultLibStore.set("fail", "Kit", "return { 1 }");
	assert.deepEqual(await shipped(), [["Kit"]]);
	assert.deepEqual(await shipped(), [["Kit"]]);
});

test("define names every library it dropped to make room, and those it kept before one failed", async () => {
	const registry = new SessionRegistry({ record() {}, all: () => new Map() });
	registry.add(editSession("full", [], ({ arguments: args }) => ({ content: [], structuredContent: { value: { name: args._defineLib?.name, exports: [] } } })));
	const define = async args => (await localService(registry).call("define", args)).content[0].text;
	for (let index = 0; index < 32; index++) assert.doesNotMatch(await define({ name: `Lib${index}`, source: "return {}" }), /dropped/);
	assert.deepEqual(JSON.parse(await define({ name: "Extra", source: "return {}" })).dropped, ["Lib0"]);
	assert.match(await define({ libs: { Good: "return {}", bad: "return {}" } }), /Invalid library name "bad".*Good.* (was|were) defined/s);
	assert.match(await define({ name: "GOOD", source: "return {}" }), /differs from "Good" only in case/);
	await define({ name: "GOOD", source: "" });
	assert.ok(new LibStore().list("full").some(({ name }) => name === "Good"), "its file went with a name that was never there");
});

test("run_timeline sends libraries ahead for an assertion once, however the assertion names them", async () => {
	defaultLibStore.set("assert", "Kit", "return {}");
	const calls = [];
	const registry = new SessionRegistry({ record() {}, all: () => new Map() });
	registry.add(editSession("assert", calls, () => ({ ...ok, libsSynced: true })));
	const service = localService(registry);
	const names = () => calls.splice(0).map(call => [call.name, Object.keys(call.arguments._libs ?? {})]);

	await service.call("run_timeline", { events: [] });
	assert.deepEqual(names(), [["run_timeline", []]]);
	await service.call("run_timeline", { events: [], assertion: "local kits = tart['l' .. 'ib'] return kits.Kit.ok(ctx)" });
	assert.deepEqual(names(), [["run_luau", ["Kit"]], ["run_timeline", []]]);
	await service.call("run_timeline", { events: [], assertion: "return true" });
	assert.deepEqual(names(), [["run_timeline", []]]);
	await service.call("run_luau", { code: "return 1" });
	assert.deepEqual(names(), [["run_luau", []]]);
});
