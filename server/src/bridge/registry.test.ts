import assert from "node:assert/strict";
import { it, mock } from "node:test";
import type { WebSocket } from "ws";
import type { Manifest } from "../manifest.js";
import { SessionRegistry } from "./registry.js";
import { Playtest } from "./playtest.js";
import { Session } from "./session.js";

const socket = { OPEN: 1, readyState: 1, send: () => {}, close: () => {} } as unknown as WebSocket;
const manifest = { record: () => {}, places: () => [], load: () => {} } as unknown as Manifest;

it("isBusy while a call is in flight or a playtest is attached, so the bridge won't restart then", async () => {
	const registry = new SessionRegistry(manifest);
	const studio = new Session(socket, "studio", "1", "Place", []);
	registry.add(studio);
	assert.equal(registry.isBusy(), false);

	const call = studio.call("run_luau", {});
	assert.equal(registry.isBusy(), true);
	studio.dispose("test over");
	await assert.rejects(call);
	assert.equal(registry.isBusy(), false);

	const peer = new Session(socket, "peer", "1", "Place", []);
	peer.role = "server";
	peer.linkId = "studio";
	const attached = await registry.attachPeer(peer);
	assert.ok("test" in attached);
	assert.equal(registry.isBusy(), true);
	attached.test.leave(peer);
	assert.equal(registry.isBusy(), false);

	registry.beginTest(studio, true);
	assert.equal(registry.isBusy(), true, "nothing has attached yet, but Studio is launching it");
});

it("everyone waiting on a playtest shares its deadline, which a dropped DataModel extends", async (t) => {
	t.after(() => mock.timers.reset());
	mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
	const peer = (role: "server" | "client") => Object.assign(new Session(socket, role, "1", "Place", []), { role });
	const test = new Playtest(true);
	test.expect(2);
	const [server, client] = [peer("server"), peer("client")];
	test.join(server, 0);
	test.join(client, 0);

	assert.deepEqual(await test.ready(3), { ready: false, reason: "it was started with 2 client(s)" });
	mock.timers.tick(89_000);
	const last = test.ready(2);
	mock.timers.tick(1_000);
	assert.deepEqual(await last, { ready: false, reason: "1 of 2 client(s) hasn't connected" });
	assert.equal((await test.ready(2)).ready, false);

	test.leave(client);
	const back = test.ready(1);
	mock.timers.tick(5_000);
	test.join(client, 0);
	assert.deepEqual(await back, { ready: true });
});
