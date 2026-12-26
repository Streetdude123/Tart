import test from "node:test";
import assert from "node:assert/strict";
import { extendPlaytestTool, findUnused, runPlaytestOnce, stopWithLogs } from "../dist/playtest-run.js";

test("extendPlaytestTool adds run action and fields without mutating input", () => {
	const original = {
		name: "playtest",
		description: "Starts or stops.",
		inputSchema: {
			type: "object",
			properties: {
				action: { type: "string", enum: ["start", "stop", "status"] },
				players: { type: "integer" },
			},
			required: ["action"],
		},
	};
	const extended = extendPlaytestTool(original);
	assert.deepEqual(original.inputSchema.properties.action.enum, ["start", "stop", "status"]);
	assert.deepEqual(extended.inputSchema.properties.action.enum, ["start", "stop", "status", "run"]);
	assert.ok(extended.inputSchema.properties.server);
	assert.ok(extended.inputSchema.properties.client);
	assert.ok(extended.inputSchema.properties.logs);
	assert.ok(extended.inputSchema.properties.waitUntil);
});

test("runPlaytestOnce starts, runs server/client + logs, and stops in one call", async () => {
	const calls = [];
	const service = {
		call: async (name, args) => {
			calls.push({ name, args });
			if (name.endsWith("playtest") && args.action === "start") {
				return { content: [{ type: "text", text: "Playtest started." }] };
			}
			if (name.endsWith("playtest") && args.action === "stop") {
				return { content: [{ type: "text", text: "Playtest stopped. Studio is back in Edit mode." }] };
			}
			if (name.endsWith("run_luau")) {
				return { content: [{ type: "text", text: `returned: ${args.context}` }] };
			}
			if (name.endsWith("get_logs")) {
				return { content: [{ type: "text", text: `log:${args.context}` }] };
			}
			throw new Error("unexpected " + name);
		},
	};

	const result = await runPlaytestOnce(service, "a__playtest", {
		action: "run",
		server: "return 1",
		client: "return 2",
		check: "return 3",
		waitUntil: "return true",
		logs: true,
	});
	assert.equal(result.isError, undefined);
	assert.deepEqual(
		calls.map((c) => `${c.name}:${c.args.action ?? c.args.context}`),
		["a__playtest:start", "a__run_luau:server", "a__run_luau:client", "a__run_luau:server", "a__get_logs:server", "a__get_logs:client", "a__playtest:stop"],
	);
	const text = result.content[0].text;
	assert.match(text, /server:\nreturned: server/);
	assert.match(text, /client:\nreturned: client/);
	assert.match(text, /check:\nreturned: server/);
	assert.match(text, /server_logs:\nlog:server/);
	assert.match(text, /client_logs:\nlog:client/);
	assert.doesNotMatch(text, /Playtest stopped/);
});

test("a run gives the pictures its client took, also when that code failed", async () => {
	const image = { type: "image", data: "AA==", mimeType: "image/jpeg" };
	for (const isError of [undefined, true]) {
		const service = { call: async (name) => ({ content: [{ type: "text", text: "ok" }, ...(name.endsWith("run_luau") ? [image] : [])], ...(name.endsWith("run_luau") && isError ? { isError } : {}) }) };
		const result = await runPlaytestOnce(service, "a__playtest", { action: "run", client: "tart.Shot()" });
		assert.deepEqual(result.content[1], image);
		assert.equal(result.isError, isError);
	}
});

test("a run ends with the game's errors, once, and is no failure", async () => {
	const line = "game errors: 2 on the server: ServerScriptService.Shop:12: boom";
	const text = (...texts) => ({ content: texts.map((text) => ({ type: "text", text })) });
	const service = { call: async (name, { action }) => (action === "start" ? text("Playtest started.", line) : action === "stop" ? text("Playtest stopped.", line) : text("returned: 1", line)) };
	const run = (args) => runPlaytestOnce(service, "playtest", { action: "run", ...args });
	assert.deepEqual(await run({ server: "return 1" }), text(`server:\nreturned: 1\n\n${line}`));
	assert.deepEqual(await run({}), text(`Playtest stopped.\n${line}`));
});

test("a run passes on how its playtest came up, as data and in words", async () => {
	const structuredContent = { open: true, players: 1, noVariables: "the debugger can't be used", ready: { seconds: 1.2, by: [".tart/ready.server.luau"] } };
	const service = { call: async (_, { action }) => (action === "start" ? { content: [{ type: "text", text: "Playtest started." }], structuredContent } : { content: [], structuredContent: { ok: true, value: 1, logs: [] } }) };
	const { noVariables, ready } = structuredContent;
	const { content, structuredContent: data } = await runPlaytestOnce(service, "playtest", { action: "run", server: "return 1", format: "json" });
	assert.deepEqual(data, { noVariables, ready, server: { value: 1 } });
	assert.match(content[0].text, /^server:\n1\n\n/);
	assert.match(content[0].text, /No variables: the debugger can't be used\.\n\nReady 1\.2s after connecting, by \.tart\/ready\.server\.luau\./);
});

test("a run whose start failed stops only a playtest that is there", async () => {
	for (const open of [true, false]) {
		const actions = [];
		const service = { call: async (_, { action }) => (actions.push(action), action === "start" ? { content: [{ type: "text", text: "no" }], structuredContent: { open }, isError: true } : { content: [] }) };
		assert.equal((await runPlaytestOnce(service, "playtest", { action: "run", server: "return 1" })).isError, true);
		assert.deepEqual(actions, open ? ["start", "stop"] : ["start"]);
	}
});

test("runPlaytestOnce always stops playtest even if server snippet throws", async () => {
	const actions = [];
	const service = {
		call: async (name, args) => {
			actions.push(`${name}:${args.action ?? args.context}`);
			if (name === "run_luau") throw new Error("boom");
			return { content: [{ type: "text", text: "ok" }] };
		},
	};
	await assert.rejects(() => runPlaytestOnce(service, "playtest", { action: "run", server: "error('boom')" }), /boom/);
	assert.deepEqual(actions, ["playtest:start", "run_luau:server", "playtest:stop"]);
});

test("a stop that is asked for the logs reads them first", async () => {
	const calls = [];
	const service = { call: async (name, { action, context }) => (calls.push(`${name}:${action ?? context}`), { content: [{ type: "text", text: action ? "Playtest stopped." : `log:${context}` }] }) };
	assert.equal(findUnused({ action: "stop", logs: true }), undefined);
	const { content } = await stopWithLogs(service, "a__playtest");
	assert.deepEqual(calls, ["a__get_logs:server", "a__get_logs:client", "a__playtest:stop"]);
	assert.deepEqual(content.map(({ text }) => text), ["Playtest stopped.", "server_logs:\nlog:server", "client_logs:\nlog:client"]);
});

test("what an action would leave out is refused, naming the action that takes it", async () => {
	assert.match(findUnused({ action: "start", players: 2, server: "return 1", waitUntil: "return true" }), /"start" has no use for server, waitUntil.*action "run"/);
	assert.match(findUnused({ action: "stop", scripts: [] }), /"stop" has no use for scripts/);
	assert.match(findUnused({ action: "status", logs: true, place: "" }), /"status" has no use for logs/);
	for (const args of [{ action: "start", players: 2, format: "json", logs: false, server: "" }, { action: "stop" }]) assert.equal(findUnused(args), undefined);
	const service = { call: () => assert.fail("it started a playtest") };
	assert.match((await runPlaytestOnce(service, "playtest", { action: "run", waitUntil: "return true" })).content[0].text, /none was given/);
});
