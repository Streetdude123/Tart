import assert from "node:assert/strict";
import { it, mock } from "node:test";
import type { WebSocket } from "ws";
import type { Manifest } from "../manifest.js";
import { LinkedSocket } from "./links.js";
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
	const link = new LinkedSocket(1, studio, socket, registry.openTest(studio));
	link.test.link(link);
	const test = registry.attachLinked(peer, link, 0);
	assert.equal(registry.isBusy(), true);
	test.leave(peer);
	link.drop(true);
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
	assert.deepEqual(await back, { ready: true, player: 1 });
});

const client = (sessionId: string, numbers: { player?: number; studioPlayer?: number } = {}) =>
	Object.assign(new Session(socket, sessionId, "1", "Place", []), { role: "client", ...numbers });

function* orders<T>(items: T[]): Generator<T[]> {
	if (items.length === 0) yield [];
	for (const [index, item] of items.entries()) for (const rest of orders(items.filter((_, other) => other !== index))) yield [item, ...rest];
}

it("a client keeps its number whatever order they come back to a new bridge in, and no other gets it or that of one that left", () => {
	const come = [
		() => client("a", { player: 1, studioPlayer: 1 }),
		() => client("b", { player: 4, studioPlayer: 2 }),
		() => client("c", { studioPlayer: 2 }),
		() => client("d"),
	];
	for (const order of orders([0, 1, 2, 3])) {
		const test = new Playtest(false);
		test.resume([1, 2, 4]);
		const clients: Record<number, Session> = {};
		for (const index of order) test.join((clients[index] = come[index]!()), 0);
		assert.deepEqual([clients[0]!.player, clients[1]!.player], [1, 4], `order ${order}`);
		assert.deepEqual([clients[2]!.player, clients[3]!.player].sort(), [5, 6], `order ${order}`);
	}
});

it("a number belongs to the client that has it: one that left takes it along, and names who is open", async () => {
	const test = new Playtest(false);
	test.resume([]);
	test.join(Object.assign(client("server"), { role: "server" as const }), 0);
	const [one, two, three] = [client("one"), client("two"), client("three")];
	for (const joining of [one, two, three]) test.join(joining, 0);
	test.linked();
	test.leave(two, true);
	assert.equal(await test.peer("client", 2), "client 2 left this playtest; open: client 1, 3");
	assert.equal(await test.peer("client", 3), three);
	assert.equal(await test.peer("client", 9), "this playtest has no client 9; open: client 1, 3");
	assert.match(test.describe(), /2 clients \(1, 3\)/);
	test.leave(one, true);
	assert.equal(await test.peer("client"), three);
	const next = client("next", { studioPlayer: 2 });
	test.join(next, 0);
	assert.equal(next.player, 4);

	const reloaded = client("three, reloaded");
	test.succeed(three, reloaded);
	test.join(reloaded, 0);
	assert.equal(reloaded.player, 3);
	assert.equal(await test.peer("client", 3), reloaded);
});

it("a call for a client on its way back waits as long as the test does, or until its caller goes", async (t) => {
	t.after(() => mock.timers.reset());
	mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
	const test = new Playtest(false);
	test.resume([1, 2]);
	const [asked, unnamed] = [test.peer("client", 2), test.peer("client")];
	const two = client("two", { player: 2 });
	test.join(two, 0);
	assert.equal(await asked, two);
	const caller = new AbortController();
	const given = test.peer("client", 1, caller.signal);
	caller.abort();
	assert.match(String(await given), /^client 1 /);
	const late = test.peer("client", 1);
	mock.timers.tick(20_000);
	assert.match(String(await late), /^client 1 .*; open: client 2$/);
	assert.equal(await unnamed, two);
});
