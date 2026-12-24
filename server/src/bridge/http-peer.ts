import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { WebSocket } from "ws";
import { isValidToken } from "../auth.js";
import { config, log } from "../config.js";

// A DataModel that died mid-poll only shows once the poll ends, so this bounds how long it looks alive.
const POLL_WAIT_MS = 5_000;
const IDLE_EXPIRE_MS = 12_000;
const ROBLOX_ORIGIN = /^https:\/\/([a-z0-9-]+\.)*roblox\.com$/i;

/**
 * Minimal WebSocket-compatible adapter backed by HTTP long-polling so playtest peers never
 * consume Studio's capped WebStreamClient slots.
 */
class HttpPeerSocket extends EventEmitter {
	readonly OPEN = 1;
	readonly CLOSED = 3;
	readyState = 1;

	private readonly queue: string[] = [];
	private waiter?: (messages: string[]) => void;
	private waiterTimer?: NodeJS.Timeout;
	private idleTimer?: NodeJS.Timeout;
	private polling = false;
	private corked = false;
	private flushQueued = false;

	constructor(private readonly onClosed: () => void) {
		super();
		this.armIdle();
	}

	send(data: string): void {
		if (this.readyState !== this.OPEN) return;
		this.queue.push(data);
		if (this.flushQueued) return;
		this.flushQueued = true;
		// Waits for the end of the tick, so a burst wakes the poll once instead of once per message.
		setImmediate(() => {
			this.flushQueued = false;
			this.wakePoll();
		});
	}

	/** Hands the peer a POST body: one message per line. Whatever that queues belongs in the POST's own response. */
	receive(body: string): string[] {
		this.touch();
		this.corked = true;
		try {
			for (const line of body.split("\n")) {
				if (this.readyState !== this.OPEN) break;
				if (line) this.emit("message", Buffer.from(line, "utf8"));
			}
		} finally {
			this.corked = false;
		}
		return this.drain();
	}

	private wakePoll(): void {
		if (!this.waiter || this.corked || this.queue.length === 0) return;
		const deliver = this.waiter;
		this.clearWaiter();
		deliver(this.drain());
	}

	drain(): string[] {
		if (this.queue.length === 0) return [];
		return this.queue.splice(0, this.queue.length);
	}

	poll(): Promise<string[]> {
		this.disarmIdle();
		const immediate = this.drain();
		if (immediate.length > 0) {
			this.armIdle();
			return Promise.resolve(immediate);
		}
		if (this.readyState !== this.OPEN) {
			return Promise.resolve([]);
		}
		if (this.waiter) {
			const prev = this.waiter;
			this.clearWaiter();
			prev([]);
		}
		this.polling = true;
		return new Promise<string[]>((resolve) => {
			this.waiter = (messages) => {
				this.polling = false;
				if (this.readyState === this.OPEN) this.armIdle();
				resolve(messages);
			};
			this.waiterTimer = setTimeout(() => {
				if (!this.waiter) return;
				const finish = this.waiter;
				this.clearWaiter();
				finish([]);
			}, POLL_WAIT_MS);
		});
	}

	touch(): void {
		if (!this.polling && this.readyState === this.OPEN) this.armIdle();
	}

	close(_code?: number, _reason?: string): void {
		if (this.readyState === this.CLOSED) return;
		this.readyState = this.CLOSED;
		this.disarmIdle();
		if (this.waiter) {
			const finish = this.waiter;
			this.clearWaiter();
			finish(this.drain());
		}
		this.onClosed();
		this.emit("close");
	}

	private clearWaiter(): void {
		this.waiter = undefined;
		if (this.waiterTimer) {
			clearTimeout(this.waiterTimer);
			this.waiterTimer = undefined;
		}
	}

	private armIdle(): void {
		this.disarmIdle();
		this.idleTimer = setTimeout(() => {
			if (!this.polling && this.readyState === this.OPEN) {
				this.close(1001, "peer poll idle timeout");
			}
		}, IDLE_EXPIRE_MS);
	}

	private disarmIdle(): void {
		if (this.idleTimer) {
			clearTimeout(this.idleTimer);
			this.idleTimer = undefined;
		}
	}
}

function readBody(req: IncomingMessage, maxBytes: number): Promise<string> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let total = 0;
		req.on("data", (chunk: Buffer) => {
			total += chunk.length;
			if (total > maxBytes) {
				reject(new Error("payload too large"));
				req.destroy();
				return;
			}
			chunks.push(chunk);
		});
		req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
		req.on("error", reject);
	});
}

function writeJson(res: ServerResponse, status: number, payload: unknown): void {
	const body = JSON.stringify(payload);
	res.writeHead(status, {
		"Content-Type": "application/json",
		"Content-Length": Buffer.byteLength(body),
	});
	res.end(body);
}

export function createHttpPeerHandler(
	attachSocket: (socket: WebSocket, req: IncomingMessage) => void,
): { handle: (req: IncomingMessage, res: ServerResponse) => void; closeAll: () => void } {
	const peers = new Map<string, HttpPeerSocket>();

	const handle = (req: IncomingMessage, res: ServerResponse): void => {
		// Checked before it is parsed: a webpage can ask for anything, and URL throws at a path like "//".
		if (!req.url?.startsWith("/peer/")) {
			res.writeHead(404);
			res.end("not found");
			return;
		}
		const url = new URL(req.url, "http://127.0.0.1");

		const origin = req.headers.origin;
		if (origin !== undefined && !ROBLOX_ORIGIN.test(origin)) {
			log(`refused HTTP peer from ${req.socket.remoteAddress} -- origin ${origin}`);
			res.writeHead(403);
			res.end("forbidden");
			return;
		}

		const token = req.headers["x-gizmo-token"];
		if (typeof token !== "string" || !isValidToken(token)) {
			res.writeHead(401);
			res.end("unauthorized");
			return;
		}

		const headerSession = req.headers["x-gizmo-session"];
		const sessionId = typeof headerSession === "string" && headerSession ? headerSession : url.searchParams.get("session");
		if (!sessionId) {
			writeJson(res, 400, { error: "missing session id" });
			return;
		}

		if (req.method === "POST" && url.pathname === "/peer/send") {
			void readBody(req, config.maxFrameBytes)
				.then(async (raw) => {
					let peer = peers.get(sessionId);
					const greeting = peer === undefined;
					if (!peer) {
						peer = new HttpPeerSocket(() => {
							if (peers.get(sessionId) === peer) peers.delete(sessionId);
						});
						peers.set(sessionId, peer);
						attachSocket(peer as unknown as WebSocket, req);
					}
					let messages = peer.receive(raw);
					// The first message is the hello, and its reply can take a moment to work out.
					if (greeting && messages.length === 0) messages = await peer.poll();
					writeJson(res, 200, { messages, open: peer.readyState === peer.OPEN });
				})
				.catch((err: Error) => {
					writeJson(res, 400, { error: err.message });
				});
			return;
		}

		if (req.method === "GET" && url.pathname === "/peer/poll") {
			const peer = peers.get(sessionId);
			if (!peer) {
				writeJson(res, 410, { messages: [], open: false });
				return;
			}
			// A dropped poll means the DataModel died or is about to say hello again; either way this peer is done.
			res.once("close", () => {
				if (!res.writableEnded) peer.close(1001, "the poll was dropped");
			});
			void peer.poll().then((messages) => {
				if (res.writableEnded || res.destroyed) return;
				writeJson(res, 200, { messages, open: peer.readyState === peer.OPEN });
			});
			return;
		}

		if (req.method === "POST" && url.pathname === "/peer/close") {
			const peer = peers.get(sessionId);
			if (peer) peer.close(1000, "peer closed");
			writeJson(res, 200, { ok: true });
			return;
		}

		res.writeHead(405);
		res.end("method not allowed");
	};

	const closeAll = (): void => {
		for (const peer of Array.from(peers.values())) peer.close(1001, "bridge closed");
		peers.clear();
	};

	return { handle, closeAll };
}
