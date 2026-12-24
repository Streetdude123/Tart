import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type { WebSocket } from "ws";
import type { SessionRole } from "../protocol.js";
import type { Playtest } from "./playtest.js";
import type { Session } from "./session.js";

const PREFIX = "peer ";
const OPENED = "+";
const GONE = "-";
/** Its plugin has heard its window, and which client it is, if it is one. */
const READY = /^ready(?: (\d+))?$/;
const SOCKETS = "/playtest/";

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
 * say hello. It says who the DataModel is and when it ends. Its messages go over a socket of its own, which is quicker,
 * or over this when Studio refused one or it dropped.
 */
export class LinkedSocket extends EventEmitter {
	readonly OPEN = 1;
	readonly CLOSED = 3;
	private closed = false;
	private address = "";
	/** Which client of its playtest it is, as its window numbers them. */
	player?: number;
	private settle!: () => void;
	/** Its window has said which client it is, if any, or the link is gone. A hello over its own socket can come first. */
	readonly numbered = new Promise<void>((resolve) => (this.settle = resolve));
	/** Set once it has said hello. */
	peer?: Session;
	/** The DataModel itself is gone, not just the way to it. */
	lost = false;

	constructor(
		/** The order Studio linked it in. The window keeps it across reconnects. */
		readonly number: number,
		readonly window: Session,
		private readonly relay: WebSocket,
		public test: Playtest,
	) {
		super();
	}

	/** Its window's connection carries it, so it can't be more open than that. */
	get readyState(): number {
		return this.closed ? this.CLOSED : this.relay.readyState;
	}

	ready(player?: number): void {
		this.player = player;
		this.settle();
	}

	offerSocket(port: number): void {
		this.address = `${SOCKETS}${randomUUID()}`;
		addresses.set(this.address, this);
		this.send(`socket ws://127.0.0.1:${port}${this.address}`);
	}

	withdrawSocket(): void {
		addresses.delete(this.address);
	}

	send(data: string): void {
		if (this.readyState === this.OPEN) this.relay.send(`${PREFIX}${this.number} ${data}`);
	}

	close(): void {
		this.send(GONE);
		this.drop();
	}

	drop(lost = false): void {
		if (this.closed) return;
		this.closed = true;
		this.lost = lost;
		this.withdrawSocket();
		this.settle();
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
		/** The window's playtest that a new DataModel is part of. */
		private readonly testFor: () => Playtest,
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
		const word = body.length <= 16 ? body.toString("latin1") : "";

		if (word === OPENED) {
			this.sockets.get(number)?.drop();
			const socket = new LinkedSocket(number, this.window, this.relay, this.testFor());
			socket.once("close", () => this.sockets.delete(number));
			this.sockets.set(number, socket);
			this.attach(socket);
			socket.test.link(socket);
			// Before its plugin has said anything, since each turn in a DataModel that is starting up takes a long frame.
			socket.offerSocket(this.port);
			return true;
		}
		const ready = READY.exec(word);
		if (ready) this.sockets.get(number)?.ready(ready[1] === undefined ? undefined : Number(ready[1]));
		else if (word === GONE) this.sockets.get(number)?.drop(true);
		else this.sockets.get(number)?.emit("message", body);
		return true;
	}

	/** The window's own connection ended, so nothing reaches them until it's back. */
	closeAll(): void {
		for (const socket of [...this.sockets.values()]) socket.drop();
	}
}
