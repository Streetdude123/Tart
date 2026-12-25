import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.TART_HOME = mkdtempSync(join(tmpdir(), "tart-libs-"));
process.env.TART_GIT = "off";

const { openAnswering, openRegistry } = await import("../dist/bridge/stand-ins.testing.js");
const { LibStore, defaultLibStore } = await import("../dist/libs.js");
const { localService } = await import("../dist/mcp.js");
const { connectPlugin, serveHere } = await import("./harness.mjs");

const ok = { content: [{ type: "text", text: "ok" }] };

const editSession = (id, calls, reply) => openAnswering(id, ["run_luau", "run_timeline"], call => {
	calls.push(call);
	return reply(call);
});

test("a timeline part gets the libraries, which count as sent only once the plugin says so", { timeout: 5000 }, async t => {
	defaultLibStore.set("place", "Kit", "return {}");
	let synced = false;
	const { box } = await serveHere(t);
	const edit = await connectPlugin(box, { placeName: "Place", placeId: "place", onCall: () => (synced ? { ...ok, libsSynced: true } : ok) });
	const peer = await edit.playtest({ role: "server" });
	const part = () => peer.request("tool/invoke", { name: "timeline_part", arguments: { context: "plugin", events: [] } });

	await part();
	synced = true;
	await part();
	await part();
	assert.deepEqual(edit.calls.map(call => Object.keys(call.arguments._libs ?? {})), [["Kit"], ["Kit"], []]);
});

// RunLuau.luau stores the libraries before it runs anything, so a snippet that errors has still taken them.
test("a failing snippet that took its libraries isn't sent them again, and a refused one is", async () => {
	defaultLibStore.set("fail", "Kit", "return {}");
	const calls = [];
	let acknowledges = true;
	const failed = { content: [{ type: "text", text: "error: nil index" }], isError: true };
	const registry = openRegistry(editSession("fail", calls, ({ arguments: args }) => (acknowledges && args._libs ? { ...failed, libsSynced: true } : failed)));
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
	const registry = openRegistry(editSession("full", [], ({ arguments: args }) => ({ content: [], structuredContent: { value: { name: args._defineLib?.name, exports: [] } } })));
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
	const registry = openRegistry(editSession("assert", calls, () => ({ ...ok, libsSynced: true })));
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
