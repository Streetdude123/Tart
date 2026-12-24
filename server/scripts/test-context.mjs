import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { config } from "../dist/config.js";
import { loadOrCreateToken } from "../dist/auth.js";
import { Session } from "../dist/bridge/session.js";
import { SessionRegistry } from "../dist/bridge/registry.js";
import { startBridge } from "../dist/bridge/server.js";
import { classicTools, localService } from "../dist/mcp.js";
import { PLAYTEST, openAsPeer, until } from "./harness.mjs";
import { PROTOCOL_VERSION } from "../dist/protocol.js";

function editSession(id, messages) {
	const socket = { readyState: 1, OPEN: 1, send: raw => messages.push(JSON.parse(raw)) };
	const tools = ["run_luau", "playtest", "get_logs", "run_timeline", "search_scripts", "profile_scripts"].map(name => ({
		name, description: name, inputSchema: { type: "object", properties: { code: { type: "string" } } },
	}));
	return new Session(socket, id, id, id, tools);
}

test("loading hints preserve tool schemas and place routing", async () => {
	const registry = new SessionRegistry({ record() {}, all: () => new Map() });
	for (const id of ["first", "second"]) registry.add(editSession(id, []));
	const list = await localService(registry).list();
	for (const id of ["first", "second"]) {
		const eager = list.find(tool => tool.name === id + "__run_luau");
		const specialist = list.find(tool => tool.name === id + "__profile_scripts");
		assert.equal(eager._meta["anthropic/alwaysLoad"], true);
		const upfront = list.filter(tool => tool.name.startsWith(id + "__") && tool._meta?.["anthropic/alwaysLoad"]);
		assert.deepEqual(upfront.map(tool => tool.name).sort(), [id + "__playtest", id + "__run_luau"]);
		assert.equal(list.filter(tool => tool.name.startsWith(id + "__")).length, 6);
		assert.equal(specialist._meta?.["anthropic/alwaysLoad"], undefined);
		assert.deepEqual(specialist.inputSchema, eager.inputSchema);
		assert.equal(registry.resolve(specialist.name).session.sessionId, id);
	}
});

test("the listing keeps its bytes while a remembered place disconnects and returns", async t => {
	const previous = config.listOfflineTools;
	config.listOfflineTools = true;
	t.after(() => { config.listOfflineTools = previous; });
	const entries = new Map();
	const manifest = {
		record: (placeId, placeName, tools) => entries.set(placeId, { placeName, tools, updatedAt: "" }),
		all: () => entries,
	};
	const registry = new SessionRegistry(manifest);
	const service = localService(registry);
	const listing = async () => JSON.stringify(classicTools(await service.list()));
	const first = editSession("place", []);
	registry.add(first);
	const online = await listing();

	registry.remove(first);
	assert.equal(await listing(), online);
	registry.add(editSession("place", []));
	assert.equal(await listing(), online);
});

/** A bridge holding the named edit sessions. `connect` adds a Play Solo peer to the one called "edit". */
async function openBridge(t, sessions) {
	const folder = mkdtempSync(join(tmpdir(), "tart-context-"));
	const previous = { ...config };
	config.tokenPath = join(folder, "token");
	config.port = 0;
	t.after(() => {
		Object.assign(config, previous);
		rmSync(folder, { recursive: true, force: true });
	});
	loadOrCreateToken();
	const registry = new SessionRegistry({ record() {}, all: () => new Map() });
	for (const [id, messages] of Object.entries(sessions)) registry.add(editSession(id, messages));
	const server = await startBridge(registry, localService(registry));
	t.after(() => server.close());
	return { registry, port: server.address().port, connect: async () => {
		const solo = await connectSolo(t, await openAsPeer(registry, "edit", server.address().port));
		sessions.edit.length = 0;
		return solo;
	} };
}

async function soloPeer(t, sessions) {
	return (await openBridge(t, sessions)).connect();
}

async function connectSolo(t, socket) {
	t.after(() => socket.terminate());
	const received = [];
	socket.on("message", raw => received.push(JSON.parse(raw)));
	const send = (method, params, id) => socket.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
	send("session/hello", {
		sessionId: "solo", role: "server", alsoClient: true,
	}, 1);
	await once(socket, "message");
	assert.equal(received.shift().result.ok, true);
	return { received, send, socket };
}

test("timeline notifications stay in one place and reach each solo peer once", { timeout: 5000 }, async t => {
	const updates = [], other = [];
	const { received, send, socket } = await soloPeer(t, { edit: updates, other });
	const value = { speed: 16, enabled: false };
	send("ctx/set", { key: "r", value });
	send("ctx/snapshot", {}, 2);
	send("ctx/clear", {});
	send("ctx/snapshot", {}, 3);
	while (received.length < 3) await once(socket, "message");
	assert.deepEqual(received.map(msg => msg.method ?? msg.id), [2, "ctx/clear", 3]);
	assert.deepEqual(received[0].result.values, { r: value });
	assert.deepEqual(received[2].result.values, {});
	const { seq } = updates[0].params;
	assert.deepEqual(updates, [{ jsonrpc: "2.0", method: "ctx/set", params: { key: "r", value, seq } }, received[1]]);
	assert.ok(received[1].params.seq > seq);
	assert.deepEqual(other, []);
});

test("a session that connects late hears what it missed, in the order the writes have", { timeout: 5000 }, async t => {
	const { registry, connect } = await openBridge(t, { edit: [] });
	const { context } = registry.get("edit");
	const cleared = context.clear();
	const first = context.set("a", 1, "server");
	const second = context.set("b", 2, "server");
	const { received, socket } = await connect();
	while (received.length < 3) await once(socket, "message");
	assert.deepEqual(received.map(msg => [msg.method, msg.params]), [
		["ctx/clear", { seq: cleared }],
		["ctx/set", { key: "a", value: 1, seq: first }],
		["ctx/set", { key: "b", value: 2, seq: second }],
	]);
	assert.ok(cleared < first && first < second);
});

test("a window that is back before its old connection has gone keeps its playtest", async t => {
	const { registry, port } = await openBridge(t, {});
	const token = loadOrCreateToken();
	const connect = async players => {
		const before = registry.get("window");
		const socket = new WebSocket(`ws://127.0.0.1:${port}`);
		t.after(() => socket.terminate());
		await once(socket, "open");
		const params = { token, protocolVersion: PROTOCOL_VERSION, sessionId: "window", placeId: "1", placeName: "W", tools: [], players };
		socket.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session/hello", params }));
		await until(() => ![undefined, before].includes(registry.get("window")), "its hello");
		for (const said of ["+", `ready ${PLAYTEST}`]) socket.send(`peer 1 ${said}`);
		await until(() => registry.get("window").tests.get(PLAYTEST), "its playtest");
		return socket;
	};
	const old = await connect();
	const gone = once(old, "close");
	await connect({ [PLAYTEST]: [1] });
	await gone;
	assert.ok(registry.get("window").tests.get(PLAYTEST), "it ended with the old connection");
});
