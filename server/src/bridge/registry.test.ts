import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { it, mock } from "node:test";
import type { WebSocket } from "ws";
import type { Manifest } from "../manifest.js";
import { LinkedPeers, LinkedSocket } from "./links.js";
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

/** Every order these can come in. Those in one list keep theirs. */
function* orders(lists: string[][]): Generator<string[]> {
	const left = lists.filter((list) => list.length > 0);
	if (left.length === 0) yield [];
	for (const list of left) {
		const rest = left.map((other) => (other === list ? list.slice(1) : other));
		for (const order of orders(rest)) yield [list[0]!, ...order];
	}
}

/** A window whose first playtest was just stopped: `old` says which of its DataModels had said hello by then. */
class StoppedWindow {
	private readonly registry = new SessionRegistry(manifest);
	private window!: Session;
	private peers!: LinkedPeers;
	/** In the order Studio linked them. */
	private readonly linked = new Map<string, { number: number; link?: LinkedSocket; greeted: boolean }>();
	private count = 0;
	readonly first: Playtest;

	constructor(old: Record<string, boolean>, byTart: boolean) {
		this.connect();
		if (byTart) this.registry.beginTest(this.window, true);
		for (const name of Object.keys(old)) this.do(`${name} links`);
		for (const name of Object.keys(old)) if (old[name]) this.do(`${name} greets`);
		this.first = this.window.test!;
		if (byTart) this.first.finish("the person stopped it");
	}

	private connect(): void {
		const window = new Session(socket, "studio", "1", "Place", []);
		this.registry.add(window);
		this.window = window;
		this.peers = new LinkedPeers(window, socket, 1, () => this.registry.openTest(window), (link) => {
			// As attach() in server.ts.
			link.on("close", () => link.peer && link.test.leave(link.peer, link.lost));
			[...this.linked.values()].at(-1)!.link = link;
		});
		window.links = this.peers;
	}

	private frame(name: string, text: string): void {
		this.peers.take(Buffer.from(`peer ${this.linked.get(name)!.number} ${text}`));
	}

	do(step: string): void {
		const [name, does] = step.split(" ") as [string, string];
		if (does === "links") {
			this.linked.set(name, { number: ++this.count, greeted: false });
			this.frame(name, "+");
		} else if (does === "greets") {
			const it = this.linked.get(name)!;
			it.greeted = true;
			const isServer = name.startsWith("server");
			this.frame(name, isServer ? "ready" : "ready 1");
			if (it.link!.readyState !== it.link!.OPEN) return;
			const peer = new Session(it.link as unknown as WebSocket, name, "1", "Place", []);
			Object.assign(peer, isServer ? { role: "server" } : { role: "client", player: 1 });
			this.registry.attachLinked(peer, it.link!, 0);
		} else if (does === "goes") {
			this.frame(name, "-");
			this.linked.delete(name);
		} else {
			this.connect();
			const before = [...this.linked];
			this.linked.clear();
			for (const [name, { number }] of before) {
				this.linked.set(name, { number, greeted: false });
				this.frame(name, "+");
			}
			// A stopped one never answers again.
			for (const [name, { greeted }] of before.reverse()) if (greeted && name.endsWith("2")) this.do(`${name} greets`);
		}
	}

	/** Who is in the window's playtest, as those who ask it see. */
	get state() {
		const { test } = this.window;
		return { live: test?.live, server: test?.server?.sessionId, clients: test?.clients.map(({ sessionId }) => sessionId), closing: test?.closing, others: test?.describe().includes("not answering") };
	}
}

it("a playtest started while the last one is closing keeps its own server and clients, in whatever order they come and go", () => {
	const old: Record<string, boolean>[] = [{ server1: true, client1: true }, { server1: true, client1: false }, { server1: false }, { client1: true, server1: true }];
	const wrong: string[] = [];
	let tried = 0;
	for (const [setting, byTart] of old.flatMap((names) => [[names, false], [names, true]] as const)) {
		const going = Object.keys(setting).map((name) => [`${name} goes`]);
		for (const more of [[], [["window reconnects"]]]) {
			for (const order of orders([["server2 links", "client2 links", "client2 greets"], ["server2 greets"], ...going, ...more])) {
				if (order.indexOf("server2 greets") < order.indexOf("server2 links")) continue;
				tried++;
				const window = new StoppedWindow(setting, byTart);
				for (const step of order) window.do(step);
				try {
					assert.deepEqual(window.state, { live: true, server: "server2", clients: ["client2"], closing: false, others: false });
					if (setting.server1) assert.equal(window.first.live, false);
				} catch {
					wrong.push(`${JSON.stringify({ ...setting, byTart })}: ${order.join(", ")} -> ${JSON.stringify(window.state)}`);
				}
			}
		}
	}
	assert.equal(wrong.length, 0, `${wrong.length} of ${tried} orders, such as\n${wrong.slice(0, 5).join("\n")}`);
});
