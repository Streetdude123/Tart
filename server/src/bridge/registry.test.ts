import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { it, mock } from "node:test";
import type { WebSocket } from "ws";
import type { Manifest } from "../manifest.js";
import { LinkedSocket } from "./links.js";
import { SessionRegistry } from "./registry.js";
import { Playtest } from "./playtest.js";
import { Session } from "./session.js";

const socket = { OPEN: 1, readyState: 1, send: () => {}, close: () => {} } as unknown as WebSocket;
const manifest = { record: () => {}, places: () => [], load: () => {} } as unknown as Manifest;

it("a DataModel's session moves from its link to its own socket, and back when that drops, with every message in order", () => {
	for (const socketFirst of [true, false]) {
		const relayed: string[] = [];
		const relay = { ...socket, send: (text: string) => relayed.push(text) } as unknown as WebSocket;
		const registry = new SessionRegistry(manifest);
		const window = new Session(relay, "studio", "1", "Place", []);
		const link = new LinkedSocket(1, window, relay, registry.openTest(window));
		const sent: string[] = [];
		const own = Object.assign(new EventEmitter(), { OPEN: 1, readyState: 1, send: (text: string) => sent.push(text), close: () => {}, terminate: () => {} });
		const heard: string[] = [];
		link.on("message", (frame) => heard.push(String(frame)));
		for (const event of ["dropped", "again"]) link.on(event, () => heard.push(event));
		const over = (text: string) => own.emit("message", Buffer.from(text));

		if (socketFirst) {
			link.carry(own as unknown as WebSocket);
			over("m2");
		}
		link.take(Buffer.from("m1"));
		link.send("a");
		link.take(Buffer.from("moved"));
		if (!socketFirst) {
			link.send("b");
			link.carry(own as unknown as WebSocket);
			over("m2");
		}
		link.send("c");
		over("m3");
		assert.deepEqual(heard.splice(0), ["m1", "m2", "m3"]);
		assert.deepEqual(relayed.splice(0), socketFirst ? ["peer 1 a", "peer 1 moved"] : ["peer 1 a", "peer 1 b", "peer 1 moved"]);
		assert.deepEqual(sent, ["c"]);

		own.readyState = 3;
		own.emit("close");
		assert.equal(link.readyState, link.CLOSED, "a call would have been sent to nobody");
		link.take(Buffer.from("hello"));
		link.send("d");
		assert.deepEqual(heard, ["dropped", "again", "hello"]);
		assert.deepEqual(relayed, ["peer 1 d"]);
	}
});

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
	const peer = (role: "server" | "client") => Object.assign(new Session(socket, role, "1", "Place", []), { role, player: 1 });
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

const client = (sessionId: string, player: number) =>
	Object.assign(new Session(socket, sessionId, "1", "Place", []), { role: "client", player });

it("a number belongs to the client that has it: one that left takes it along, and names who is open", async () => {
	const test = new Playtest(false);
	test.resume([]);
	test.join(Object.assign(client("server", 0), { role: "server" as const }), 0);
	const [one, two, three] = [client("one", 1), client("two", 2), client("three", 3)];
	for (const joining of [one, two, three]) test.join(joining, 0);
	test.linked();
	test.leave(two, true);
	assert.equal(await test.peer("client", 2), "client 2 left this playtest; open: client 1, 3");
	assert.equal(await test.peer("client", 3), three);
	assert.equal(await test.peer("client", 9), "this playtest has no client 9; open: client 1, 3");
	assert.match(test.describe(), /2 clients \(1, 3\)/);
	test.leave(one, true);
	assert.equal(await test.peer("client"), three);
	const reloaded = client("three, reloaded", 3);
	test.join(reloaded, 0);
	assert.equal(await test.peer("client", 3), reloaded);
});

it("a player's name reaches the client that player is on, whatever its number, and one nobody has says who is where", async () => {
	const test = new Playtest(true);
	test.expect(2);
	const named = (session: Session, name: string) => Object.assign(session, { call: async () => ({ content: [], structuredContent: { ok: true, value: name, logs: [] } }) });
	const [one, two] = [named(client("one", 1), "Player2"), named(client("two", 2), "Player1")];
	test.join(Object.assign(client("server", 0), { role: "server" as const }), 0);
	test.join(one, 0);
	const late = test.called("Player1");
	test.join(two, 0);
	assert.equal(await late, two);
	assert.equal(await test.called("Player2"), one);
	assert.equal(await test.called("Bob"), 'no player here is called "Bob"; client 1 is Player2, client 2 is Player1');
});

it("a call for a client on its way back waits as long as the test does, or until its caller goes", async (t) => {
	t.after(() => mock.timers.reset());
	mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
	const test = new Playtest(false);
	test.resume([1, 2]);
	const [asked, unnamed] = [test.peer("client", 2), test.peer("client")];
	const two = client("two", 2);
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
