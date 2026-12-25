// Stands between Studio and the server, so a run can see which sockets are open and cut any of them, as a bad network would.

import { writeFileSync } from "node:fs";
import WebSocket, { WebSocketServer } from "ws";
import { peerFrame, readPeerFrame, say } from "../../dist/bridge/peer-frames.js";
import { freePort } from "../harness.mjs";
import { sleep } from "./studio.mjs";

/** No playtest DataModel's hello is longer. */
const HELLO_BYTES = 2_000;
const ANSWER_BYTES = 5_000;

/** One connection of Studio's: the edit window's, or a playtest DataModel's own. */
class Tapped {
	isOpen = true;
	/** Which one it is. Shared with the window that relays for it, which can hear that later than the socket opens. */
	is = {};
	/** The DataModels a window relays for, by its number for each. */
	#peers = {};

	constructor(number, own, down, up) {
		Object.assign(this, { number, own, down, up });
	}

	get name() {
		return `#${this.number} ${this.role ?? "?"}${this.player ? ` ${this.player}` : ""}`;
	}

	peer(number) {
		return (this.#peers[number] ??= {});
	}

	get role() {
		return this.is.role;
	}

	get player() {
		return this.is.player;
	}

	/** Ends it without a goodbye, on both sides. */
	cut() {
		this.isOpen = false;
		this.down.terminate();
		this.up.terminate();
	}
}

export class Wiretap {
	/** Every connection there has been, in order. */
	#all = [];
	/** The DataModels each window connection relays for, by the address they were offered. */
	#offered = new Map();
	#listener;
	#trace;
	/** Where it writes which connection it passes on over which: see behind-tap.mjs. */
	#note;
	/** The playtest DataModels, with when each came and went. */
	linked = [];

	/** Listens where Studio expects the server, which then listens on `serverPort` instead. */
	static async open(port, trace, note) {
		const tap = new Wiretap();
		tap.#trace = trace;
		tap.port = port;
		tap.#note = note;
		tap.serverPort = await freePort();
		await tap.listen();
		return tap;
	}

	async listen() {
		this.#listener = new WebSocketServer({ host: "127.0.0.1", port: this.port, maxPayload: 0, verifyClient: ({ req }, answer) => this.#dial(req, answer) });
		this.#listener.on("connection", (down, request) => this.#join(down, request));
		await new Promise((resolve, reject) => this.#listener.once("listening", resolve).once("error", reject));
	}

	/** Studio gets in only when the server lets it, and is refused when no server is there. */
	#dial(request, answer) {
		const up = new WebSocket(`ws://127.0.0.1:${this.serverPort}${request.url}`, { maxPayload: 0 });
		up.once("open", () => {
			request.up = up;
			answer(true);
		});
		up.once("error", () => answer(false, 502));
	}

	#join(down, { url, up, socket }) {
		const tapped = new Tapped(this.#all.length + 1, this.#offered.has(url), down, up);
		this.#all.push(tapped);
		tapped.ports = [socket.remotePort, up._socket.localPort];
		if (this.#note) writeFileSync(this.#note, JSON.stringify({ port: this.port, serverPort: this.serverPort, connections: this.#all.filter(({ isOpen }) => isOpen).map(({ ports }) => ports) }));
		this.#trace?.add(tapped.name, "opened");
		down.once("close", () => this.#trace?.add(tapped.name, "closed"));
		const over = () => tapped.cut();
		for (const side of [down, up]) side.on("close", over).on("error", over);
		down.on("message", (data, isBinary) => {
			if (!tapped.role) this.#meet(tapped, data, url);
			if (!tapped.own && !isBinary && data.length < HELLO_BYTES) this.#introduce(tapped, data);
			this.#trace?.add(tapped.name, "->", data, isBinary);
			up.send(data, { binary: isBinary });
		});
		up.on("message", (data, isBinary) => {
			this.#trace?.add(tapped.name, "<-", data, isBinary);
			const offer = tapped.own ? undefined : readPeerFrame(data);
			if (offer?.kind !== "socket") return down.send(data, { binary: isBinary });
			const url = new URL(offer.url);
			this.#offered.set(url.pathname, tapped.peer(offer.number));
			// Studio must come back through here with it.
			url.port = this.port;
			down.send(peerFrame(offer.number, say.socket(url.href)));
		});
	}

	/** A DataModel says over its window which client it is, and mostly its hello. */
	#introduce(window, data) {
		const frame = readPeerFrame(data);
		if (!frame) return;
		const { kind, body } = frame;
		const peer = window.peer(frame.number);
		if (kind === "opened") this.linked.push(Object.assign(peer, { cameAt: performance.now() }));
		if (kind === "gone") peer.wentAt = performance.now();
		if (frame.player) peer.player = frame.player;
		if (!peer.role && kind === "payload" && body.toString().startsWith("{")) peer.role = JSON.parse(body.toString()).params?.role;
	}

	/** One's hello comes over its socket when that opened before the hello was ready. */
	#meet(tapped, data, url) {
		if (tapped.own) {
			const peer = this.#offered.get(url);
			if (peer && !peer.role && data.length < HELLO_BYTES && data.toString().startsWith("{")) peer.role = JSON.parse(data.toString()).params?.role;
			if (peer) tapped.is = peer;
			return;
		}
		const { params = {} } = JSON.parse(data.toString());
		tapped.is.role = params.role ?? "window";
	}

	#open(isWanted) {
		return this.#all.filter((tapped) => tapped.isOpen && tapped.role && isWanted(tapped));
	}

	window() {
		return this.#open((tapped) => tapped.role === "window").at(-1);
	}

	/** The sockets that playtest DataModels opened for themselves. */
	own(role, player) {
		return this.#open((tapped) => tapped.own && (!role || tapped.role === role) && (!player || tapped.player === player));
	}

	/** How many playtest DataModels have been offered an address. */
	get offers() {
		return this.#offered.size;
	}

	get everOwn() {
		return this.#all.filter((tapped) => tapped.own).length;
	}

	/** What `find` finds once it finds something, or undefined when time is over. */
	async until(find, withinMs = 10_000) {
		for (const deadline = Date.now() + withinMs; Date.now() < deadline; await sleep(20)) {
			const found = await find();
			if (found) return found;
		}
		return undefined;
	}

	/** Asks the window something in one frame of `bytes`, and gives how many ms its answer took, or undefined for none. */
	async frame({ down }, bytes, withinMs = 5_000) {
		const id = `frame-${bytes}`;
		const call = JSON.stringify({ jsonrpc: "2.0", id, method: "tool/call", params: { name: "run_luau", arguments: { code: "return 1" }, remainingMs: withinMs } });
		let answered;
		const hear = (data) => {
			if (data.length < ANSWER_BYTES && data.includes(id)) answered = performance.now();
		};
		down.on("message", hear);
		const startedAt = performance.now();
		// JSON may end in spaces, so the frame is long and what it asks is not.
		down.send(call.padEnd(bytes));
		await this.until(() => answered || down.readyState !== down.OPEN, withinMs);
		down.off("message", hear);
		return answered && answered - startedAt;
	}

	/** Cuts the edit window off, and gives its next connection once that is there. */
	async cutWindow() {
		const gone = this.window();
		gone?.cut();
		return this.until(() => this.window() !== gone && this.window(), 20_000);
	}

	/** Studio finds nothing on the port until `listen`. */
	close() {
		for (const { down, up } of this.#all) {
			down.terminate();
			up.terminate();
		}
		this.#listener.close();
	}
}
