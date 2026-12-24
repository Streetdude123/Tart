import { randomUUID } from "node:crypto";
import type { Session } from "./session.js";

export interface PeerWait {
	ready: boolean;
	/** Why not, when it isn't. */
	reason?: string;
}

/** A solo test attaches in a second or two; a cold launch of 8 clients runs close to a minute. */
const BOOT_MS = { solo: 20_000, multiplayer: 90_000 };
/** How long a DataModel that dropped out may take to reconnect. */
const REJOIN_MS = 10_000;
const STOP_TIMEOUT_MS = 30_000;

/**
 * One playtest, from start to end. A Studio window runs at most one, and everything that asks about it
 * (status, waiting, stopping, routing, a timeline deciding whether to reuse it) asks this.
 *
 * It ends when the window says so, which it can for any test it started. A test a person started has
 * nobody to report on it, so that one ends when the last of its DataModels is gone.
 */
export class Playtest {
	server?: Session;
	readonly clients: Session[] = [];
	/** Set once it's over, to what ended it. */
	ended?: string;
	private startedAt = Date.now();
	/** When whoever is still missing isn't coming. The one deadline for everyone who waits on this test. */
	private upBy = Date.now() + BOOT_MS.solo;
	private players?: number;
	private readonly watchers = new Set<() => void>();

	constructor(
		readonly byGizmo: boolean,
		readonly id: string = randomUUID(),
	) {}

	get live(): boolean {
		return this.ended === undefined;
	}

	/** Says how many clients are being launched, which for a test a person started isn't known. */
	expect(players: number): void {
		this.players = players;
		this.upBy = Math.max(this.upBy, Date.now() + (players > 1 ? BOOT_MS.multiplayer : BOOT_MS.solo));
	}

	/** Returns the peer's index: 0 for the server, 1-based for a client. A reconnecting DataModel gets its place back. */
	join(peer: Session, uptimeSeconds: number): number {
		this.startedAt = Math.min(this.startedAt, Date.now() - uptimeSeconds * 1000);
		if (peer.role === "server") this.server = peer;

		let index = 0;
		if (peer.role === "client" || peer.alsoClient) {
			const seat = this.clients.findIndex((client) => client.sessionId === peer.sessionId);
			index = seat >= 0 ? seat : this.clients.length;
			this.clients[index] = peer;
			index += 1;
		}
		this.changed();
		return peer.role === "server" ? 0 : index;
	}

	leave(peer: Session): void {
		if (this.server === peer) this.server = undefined;
		// Spliced rather than blanked, so client 2 becomes client 1 when the first one leaves and
		// a payload aimed at "the only client" still lands.
		const index = this.clients.indexOf(peer);
		if (index >= 0) this.clients.splice(index, 1);
		this.upBy = Math.max(this.upBy, Date.now() + REJOIN_MS);
		if (!this.byGizmo && !this.server && this.clients.length === 0) this.end("every DataModel in it closed");
		else this.changed();
	}

	end(reason: string): void {
		if (!this.live) return;
		this.ended = reason;
		const peers = new Set(this.clients.splice(0));
		if (this.server) peers.add(this.server);
		this.server = undefined;
		for (const peer of peers) {
			peer.dispose("the playtest ended");
			peer.closeSocket();
		}
		this.changed();
	}

	describe(): string {
		const clients = `${this.clients.length} client${this.clients.length === 1 ? "" : "s"}`;
		const age = `${Math.floor((Date.now() - this.startedAt) / 1000)}s old, ${clients}`;
		return this.byGizmo ? age : `${age}, started outside Gizmo`;
	}

	/** Resolves once the server and `clients` clients are attached, or it ends, or nobody else is coming. */
	async ready(clients: number): Promise<PeerWait> {
		const up = () => this.server !== undefined && this.clients.length >= clients;
		const short = this.players !== undefined && clients > this.players;
		if (short && !up()) return { ready: false, reason: `it was started with ${this.players} client(s)` };
		const settled = () => up() || !this.live;
		// Asked again after each wait, because a reconnecting DataModel moves the deadline.
		while (!settled() && Date.now() < this.upBy) await this.until(settled, this.upBy - Date.now());
		if (!this.live) return { ready: false, reason: this.ended };
		if (up()) return { ready: true };
		const absent = clients - this.clients.length;
		const missing = [this.server ? "" : "the server", absent > 0 ? `${absent} of ${clients} client(s)` : ""];
		return { ready: false, reason: `${missing.filter(Boolean).join(" and ")} hasn't connected` };
	}

	/** Ends it from inside, which is the only place Studio allows that, and returns why if it's still going. */
	async stop(): Promise<string | undefined> {
		const booted = await this.ready(0);
		const { server } = this;
		if (!this.live) return undefined;
		if (!server) return `Gizmo can't reach this playtest (${booted.reason}), so press Stop in Studio`;

		const refused = new Promise<string>((resolve) => {
			// A call that fails is what ending the test looks like from here; only an answer can refuse.
			server.call("peer", { action: "stop" }).then(
				(reply) => {
					if (reply.isError) resolve(reply.content.map((block) => (block.type === "text" ? block.text : "")).join("\n"));
				},
				() => {},
			);
		});
		const finished = this.until(() => !this.live, STOP_TIMEOUT_MS).then(() =>
			this.live ? `stop requested, but the playtest is still running after ${STOP_TIMEOUT_MS / 1000}s` : undefined,
		);
		return Promise.race([refused, finished]);
	}

	private changed(): void {
		for (const watcher of [...this.watchers]) watcher();
	}

	private until(done: () => boolean, timeoutMs: number): Promise<void> {
		if (done()) return Promise.resolve();
		return new Promise((resolve) => {
			const finish = () => {
				clearTimeout(timer);
				this.watchers.delete(watcher);
				resolve();
			};
			const watcher = () => {
				if (done()) finish();
			};
			const timer = setTimeout(finish, timeoutMs);
			this.watchers.add(watcher);
		});
	}
}
