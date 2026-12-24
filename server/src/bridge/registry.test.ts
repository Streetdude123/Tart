import assert from "node:assert/strict";
import { it } from "node:test";
import type { WebSocket } from "ws";
import type { Manifest } from "../manifest.js";
import { SessionRegistry } from "./registry.js";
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
});
