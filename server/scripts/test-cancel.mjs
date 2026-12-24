// A client that cancels: what still reaches Studio, from the process that owns the bridge and from one that shares it.

import assert from "node:assert/strict";
import test from "node:test";
import { connectPlugin, sandbox, startClient } from "./harness.mjs";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (check) => {
	for (const deadline = Date.now() + 5_000; !check(); await wait(5)) assert.ok(Date.now() < deadline, String(check));
};

async function withClients(t, env) {
	const box = await sandbox();
	const clients = [startClient(box, { env })];
	t.after(async () => {
		await Promise.all(clients.map((client) => client.stop()));
		box.remove();
	});
	await clients[0].initialize();
	const studio = await connectPlugin(box, {
		placeName: "Game",
		onCall: async ({ arguments: args }) => {
			if (args.code === "slow") await wait(600);
			return { content: [{ type: "text", text: "ok" }] };
		},
	});
	clients.push(startClient(box, { env }));
	await clients[1].initialize();
	return { clients, studio };
}

test("a cancelled script stops where it is, tells Studio, and still cleans up", async (t) => {
	const { clients, studio } = await withClients(t);
	const code = `try { for (let i = 0; i < 6; i++) await gizmo.run_luau({ code: "slow" }); } finally { await gizmo.playtest({ action: "stop" }); }`;
	for (const client of clients) {
		studio.calls.length = 0;
		studio.cancelled.length = 0;
		const reply = client.execute({ code });
		await until(() => studio.calls.length === 2);
		reply.cancel();
		await until(() => studio.calls.length === 3);
		await wait(150);
		const [, second, last] = studio.calls;
		assert.equal(studio.calls.length, 3);
		assert.equal(last.arguments.action, "stop");
		assert.deepEqual(studio.cancelled, [second.id]);
		assert.ok(second.remainingMs > 60_000 && last.remainingMs <= 15_000, `${second.remainingMs} and ${last.remainingMs}`);
		assert.equal((await client.execute({ code: "return gizmo.run_luau({ code: '', format: 'text' });" })).content[0].text, "ok");
	}
});

test("a direct tool call is cancelled too, and so are the calls of a client that dies", async (t) => {
	const { clients, studio } = await withClients(t, { GIZMO_MODE: "classic" });
	const slow = (client) => client.request("tools/call", { name: "run_luau", arguments: { code: "slow" } });
	for (const client of clients) {
		studio.cancelled.length = 0;
		const sent = studio.calls.length;
		const reply = slow(client);
		await until(() => studio.calls.length === sent + 1);
		reply.cancel();
		await until(() => studio.cancelled.length === 1);
	}
	studio.cancelled.length = 0;
	const sent = studio.calls.length;
	void slow(clients[1]);
	await until(() => studio.calls.length === sent + 1);
	await clients[1].stop();
	await until(() => studio.cancelled.length === 1);
	clients.pop();
});
