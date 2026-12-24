import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type { WebSocket } from "ws";
import type { SessionRole } from "../protocol.js";
import type { Playtest } from "./playtest.js";
import type { Session } from "./session.js";

const PREFIX = "peer ";
const OPENED = "+";
const GONE = "-";
/** Its plugin has heard its window: the playtest it is part of, which a plugin from before 2026-12-25 leaves out, and which client it is, if it is one. */
const READY = /^ready(?: ([\w-]{36}))?(?: (\d+))?$/;
const LONGEST_WORD = 64;
const SOCKETS = "/playtest/";
/** The last frame a DataModel, and then the server, sends over its link: the rest goes over the socket it opened. */
const MOVED = "moved";
/** Its plugin gave up on the socket it was offered. */
const STAY = "stay";
/** The first frame over a socket that takes over from a link which has already said hello. */
export const CARRY = "carry";

/**
 * Where a DataModel may open a socket of its own. Whoever opens one is that DataModel, without a token, so each works
 * once, is only ever said over that DataModel's link, and is taken back when the DataModel settles for the link.
 */
const addresses = new Map<string, LinkedSocket>();

/** Whether a connection may open here: anywhere, but as a DataModel's own socket only at an address it was given. */
export function mayOpen(path = "/"): boolean {
	return !path.startsWith(SOCKETS) || addresses.has(path);
}

/** Whose own socket was just opened at this address, if it is one. */
export function openedAt(path = "/"): LinkedSocket | undefined {
	const owner = addresses.get(path);
	addresses.delete(path);
	return owner;
}

/** All a DataModel says of itself, because its window has already said the rest. */
export interface LinkedHello {
	sessionId: string;
	role: SessionRole;
	/** Play Solo is one DataModel that is both server and client, so it registers as both. */
	alsoClient?: boolean;
	/** Seconds the DataModel has been running, so a reconnect doesn't reset the playtest's age. */
	uptime?: number;
}

/**
 * One playtest DataModel's link to the Studio window that spawned it, looking like a socket. It exists from when Studio
 * links the DataModel until that link is lost, which is longer than its session: the plugin in there takes a moment to
 * say hello. It says who the DataModel is and when it ends. Its messages start out over the link, and go over a socket of
 * the DataModel's own once that is open, which is quicker. Whoever holds this doesn't notice. If that socket drops, this
 * emits `dropped`, and `again` when the DataModel is back on its link, where it says hello anew.
 */
export class LinkedSocket extends EventEmitter {
	readonly OPEN = 1;
	readonly CLOSED = 3;
	private closed = false;
	private address = "";
	private own?: WebSocket;
	/** The DataModel's side of the link is done, though its socket may not have said so yet. */
	private moved = false;
	private early: Buffer[] = [];
	/** Which client of its playtest it is, as its window numbers them. */
	player?: number;
	private settle!: () => void;
	/** Its window has said which client it is, if any, or the link is gone. A hello over its own socket can come first. */
	readonly numbered = new Promise<void>((resolve) => (this.settle = resolve));
	/** Set once it has said hello. */
	peer?: Session;
	/** The DataModel itself is gone, not just the way to it. */
	lost = false;
	/** A guess until it is named. */
	test: Playtest;
	isNamed = false;

	constructor(
		/** The order Studio linked it in. The window keeps it across reconnects. */
		readonly number: number,
		readonly window: Session,
		private readonly relay: WebSocket,
	) {
		super();
		this.test = window.tests.arriving();
	}

	/** Its window's connection carries it, so it can't be more open than that. */
	get readyState(): number {
		if (this.closed) return this.CLOSED;
		return this.isCarried ? this.own!.readyState : this.relay.readyState;
	}

	private get isCarried(): boolean {
		return this.moved && this.own !== undefined;
	}

	/** Something the DataModel sent over its link. */
	take(frame: Buffer): void {
		const word = frame.length <= CARRY.length ? frame.toString("latin1") : "";
		if (word === STAY) {
			this.withdrawSocket();
			return;
		}
		if (word === MOVED) {
			this.moved = true;
			this.move();
			return;
		}
		if (this.moved) {
			// It has seen its socket drop, which this side may not have yet.
			const { own } = this;
			this.own = undefined;
			this.moved = false;
			own?.terminate();
			this.emit("again");
		}
		this.emit("message", frame);
	}

	/** Its own socket is open. */
	carry(socket: WebSocket): void {
		if (this.closed) {
			socket.close();
			return;
		}
		this.own = socket;
		socket.on("message", (frame: Buffer) => {
			if (this.own !== socket) return;
			if (this.moved) this.emit("message", frame);
			else this.early.push(frame);
		});
		socket.on("close", () => {
			if (this.own === socket && this.isCarried && !this.closed) this.emit("dropped");
		});
		this.move();
	}

	/** Both halves of the move are in, in whichever order. */
	private move(): void {
		if (!this.isCarried) return;
		this.tell(MOVED);
		for (const frame of this.early.splice(0)) this.emit("message", frame);
	}

	ready(player?: number): void {
		this.player = player;
		this.settle();
	}

	offerSocket(port: number): void {
		this.address = `${SOCKETS}${randomUUID()}`;
		addresses.set(this.address, this);
		this.tell(`socket ws://127.0.0.1:${port}${this.address}`);
	}

	withdrawSocket(): void {
		addresses.delete(this.address);
	}

	send(data: string): void {
		if (this.isCarried) this.own!.send(data);
		else this.tell(data);
	}

	private tell(data: string): void {
		if (!this.closed && this.relay.readyState === this.OPEN) this.relay.send(`${PREFIX}${this.number} ${data}`);
	}

	close(): void {
		this.tell(GONE);
		this.drop();
	}

	drop(lost = false): void {
		if (this.closed) return;
		this.closed = true;
		this.lost = lost;
		this.withdrawSocket();
		this.settle();
		this.own?.close();
		this.emit("close");
		this.test.unlink(this);
	}
}

/** The playtest DataModels one window relays for. Each frame of theirs arrives as `peer <number> <frame>`. */
export class LinkedPeers {
	private readonly sockets = new Map<number, LinkedSocket>();

	constructor(
		private readonly window: Session,
		private readonly relay: WebSocket,
		private readonly port: number,
		private readonly attach: (socket: LinkedSocket) => void,
	) {}

	/** Hands on a frame that belongs to a DataModel, and says whether it did. */
	take(frame: Buffer): boolean {
		if (frame.toString("latin1", 0, PREFIX.length) !== PREFIX) return false;
		// A replaced connection can still bring frames, and nothing would close what they open.
		if (!this.window.isOpen) return true;
		const space = frame.indexOf(" ", PREFIX.length);
		if (space < 0) return true;
		const number = Number(frame.toString("latin1", PREFIX.length, space));
		const body = frame.subarray(space + 1);
		const word = body.length <= LONGEST_WORD ? body.toString("latin1") : "";

		if (word === OPENED) {
			this.sockets.get(number)?.drop();
			const socket = new LinkedSocket(number, this.window, this.relay);
			socket.once("close", () => this.sockets.delete(number));
			this.sockets.set(number, socket);
			this.attach(socket);
			socket.test.link(socket);
			// Before its plugin has said anything, since each turn in a DataModel that is starting up takes a long frame.
			socket.offerSocket(this.port);
			return true;
		}
		const ready = READY.exec(word);
		const socket = this.sockets.get(number);
		if (!socket) return true;
		if (ready) {
			const [, test, player] = ready;
			if (test) this.window.tests.place(socket, test);
			socket.ready(player === undefined ? undefined : Number(player));
		} else if (word === GONE) socket.drop(true);
		else socket.take(body);
		return true;
	}

	/** The window's own connection ended, so nothing reaches them until it's back. */
	closeAll(): void {
		for (const socket of [...this.sockets.values()]) socket.drop();
	}
}
