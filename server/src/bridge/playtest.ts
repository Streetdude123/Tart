import { randomUUID } from "node:crypto";
import type { LinkedSocket } from "./links.js";
import { Session } from "./session.js";

export interface PeerWait {
	ready: boolean;
	/** Why not, when it isn't. */
	reason?: string;
	/** When clients were asked for: the one a call that names none reaches. */
	player?: number;
}

/** A solo test attaches in a second or two; a cold launch of 8 clients runs close to a minute. */
const BOOT_MS = { solo: 20_000, multiplayer: 90_000 };
/** How long a DataModel that dropped out, or that Studio has just linked, may take to say hello. */
const REJOIN_MS = 10_000;
/** Studio unlinks a finished test's last DataModel within a second. */
const CLOSING_MS = 5_000;
const STOP_TIMEOUT_MS = 30_000;

/**
 * One playtest, from start to end. A Studio window runs at most one, and everything that asks about it
 * (status, waiting, stopping, routing, a timeline deciding whether to reuse it) asks this.
 *
 * It is over when Studio has unlinked the last of its DataModels, however it was ended. One that Gizmo
 * started also waits for Studio's own call to return, because until then Studio won't start another.
 * DataModels that connect by themselves can die without a word, so there the window's word is enough.
 */
export class Playtest {
	server?: Session;
	/** Those that are open, by number. */
	readonly clients: Session[] = [];
	/** Set once it's over, to what ended it. */
	ended?: string;
	private readonly links = new Set<LinkedSocket>();
	/** Its server is gone or Studio says it's done, so nothing new joins it and the rest will follow. */
	private closingSince?: number;
	/** What the window said ended it. */
	private reported?: string;
	private startedAt = Date.now();
	/** When whoever is still missing isn't coming. The one deadline for everyone who waits on this test. */
	private upBy = Date.now() + BOOT_MS.solo;
	private launching?: number;
	/** Each client's number, by session. */
	private readonly numbers = new Map<string, number>();
	/** Every number a client of it has had, some of them perhaps on an earlier connection of its window. None goes to another client. */
	private readonly used = new Set<number>();
	/** Those whose DataModel is gone. */
	private readonly left = new Set<number>();
	/** Its window has come back, and is still naming the DataModels it has linked. */
	private linking = false;
	private hadServer = false;
	private readonly watchers = new Set<() => void>();

	constructor(
		readonly byGizmo: boolean,
		readonly id: string = randomUUID(),
	) {}

	get live(): boolean {
		return this.ended === undefined;
	}

	get closing(): boolean {
		return this.live && this.closingSince !== undefined;
	}

	/** Studio has linked one of its DataModels, whose plugin may not be running yet. */
	link(socket: LinkedSocket): void {
		socket.test = this;
		this.links.add(socket);
		this.upBy = Math.max(this.upBy, Date.now() + REJOIN_MS);
		this.changed();
	}

	unlink(socket: LinkedSocket): void {
		if (!this.links.delete(socket)) return;
		if (socket.lost && socket.peer?.role === "server") this.closingSince ??= Date.now();
		this.settle();
	}

	/** Its window is back, and names what it has linked before it says `linked`. */
	resume(used: readonly number[]): void {
		for (const player of used) this.used.add(player);
		this.linking = true;
		this.upBy = Math.max(this.upBy, Date.now() + REJOIN_MS);
	}

	get players(): number[] {
		return [...this.used];
	}

	linked(): void {
		this.linking = false;
		this.settle();
	}

	/** The window says Studio is done with it. */
	finish(reason: string): void {
		this.reported ??= reason;
		this.closingSince ??= Date.now();
		this.settle();
	}

	private settle(): void {
		if (this.live && this.links.size === 0 && !this.linking) {
			if (this.reported !== undefined) return this.end(this.reported);
			if (!this.byGizmo && !this.server && this.clients.length === 0) return this.end("every DataModel in it closed");
		}
		this.changed();
	}

	/** Says how many clients are being launched, which for a test a person started isn't known. */
	expect(players: number): void {
		this.launching = players;
		this.upBy = Math.max(this.upBy, Date.now() + (players > 1 ? BOOT_MS.multiplayer : BOOT_MS.solo));
	}

	join(peer: Session, uptimeSeconds: number): void {
		this.startedAt = Math.min(this.startedAt, Date.now() - uptimeSeconds * 1000);
		if (peer.role === "server") {
			this.server = peer;
			this.hadServer = true;
		}
		if (peer.role === "client" || peer.alsoClient) {
			peer.player = this.numberFor(peer);
			this.numbers.set(peer.sessionId, peer.player);
			this.used.add(peer.player);
			this.left.delete(peer.player);
			const earlier = this.clients.findIndex((client) => client.player === peer.player);
			this.clients[earlier >= 0 ? earlier : this.clients.length] = peer;
			this.clients.sort((a, b) => a.player! - b.player!);
		}
		this.changed();
	}

	/** `peer` is the DataModel that `earlier` was, whatever its plugin remembers of it. */
	succeed(earlier: Session, peer: Session): void {
		if (earlier.player !== undefined) this.numbers.set(peer.sessionId, earlier.player);
	}

	private numberFor({ sessionId, player, studioPlayer }: Session): number {
		const known = this.numbers.get(sessionId);
		if (known !== undefined) return known;
		if (player !== undefined && !this.clients.some((client) => client.player === player)) return player;
		if (studioPlayer !== undefined && !this.used.has(studioPlayer)) return studioPlayer;
		return Math.max(0, ...this.used) + 1;
	}

	leave(peer: Session, isGone = false): void {
		if (this.server === peer) this.server = undefined;
		const index = this.clients.indexOf(peer);
		if (index >= 0) this.clients.splice(index, 1);
		if (index >= 0 && isGone) this.left.add(peer.player!);
		// One that is linked says hello again only after a new link, which moves the deadline itself.
		if (this.links.size === 0) this.upBy = Math.max(this.upBy, Date.now() + REJOIN_MS);
		this.settle();
	}

	/** Its server, or client `player`, or the lowest open client. Waits while it may still come, then says why it isn't there. */
	async peer(context: "server" | "client", player?: number, signal?: AbortSignal): Promise<Session | string> {
		const find = () => {
			if (context === "server") return this.server;
			if (player !== undefined) return this.clients.find((client) => client.player === player);
			const [lowest] = this.clients;
			return lowest?.player === 1 || !this.mayCome() ? lowest : undefined;
		};
		await this.waitFor(() => signal?.aborted || find() !== undefined || !this.mayCome(player), signal);
		return find() ?? (context === "server" ? "the playtest's server isn't connected" : this.absence(player));
	}

	/** Whether client `player`, or any DataModel at all, is still on its way. */
	private mayCome(player?: number): boolean {
		if (!this.live || this.closing || Date.now() >= this.upBy) return false;
		if (player !== undefined && this.left.has(player)) return false;
		if (this.linking || !this.hadServer || this.silent > 0) return true;
		return this.launching !== undefined && this.used.size < this.launching && (player ?? 1) <= this.launching;
	}

	/** Linked DataModels whose plugin hasn't said hello. */
	private get silent(): number {
		return [...this.links].filter((socket) => !socket.peer).length;
	}

	private absence(player?: number): string {
		if (player === undefined) return "no client of this playtest is connected";
		const open = this.clients.map((client) => client.player);
		const others = open.length > 0 ? `open: client ${open.join(", ")}` : "no client is open";
		if (!this.used.has(player)) return `this playtest has no client ${player}; ${others}`;
		const isGone = this.left.has(player) || this.silent === 0;
		return `client ${player} ${isGone ? "left this playtest" : "hasn't come back"}; ${others}`;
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
		for (const socket of [...this.links]) socket.close();
		this.changed();
	}

	describe(): string {
		const numbers = this.clients.map((client) => client.player);
		const inOrder = numbers.every((player, index) => player === index + 1);
		const clients = `${numbers.length} client${numbers.length === 1 ? "" : "s"}${inOrder ? "" : ` (${numbers.join(", ")})`}`;
		const { silent } = this;
		return [
			`${Math.floor((Date.now() - this.startedAt) / 1000)}s old`,
			clients,
			silent > 0 ? `${silent} DataModel(s) not answering yet` : "",
			this.closing ? "closing" : "",
			this.byGizmo ? "" : "started outside Gizmo",
		].filter(Boolean).join(", ");
	}

	/** Waits out the moment between a test ending and the last of it being gone. */
	async settled(): Promise<void> {
		if (this.closingSince === undefined) return;
		await this.until(() => !this.live, this.closingSince + CLOSING_MS - Date.now());
	}

	/** Resolves once the server, `count` clients and every client in `named` are attached, or it ends, or nobody else is coming. */
	async ready(count: number, named: readonly number[] = []): Promise<PeerWait> {
		const missing = () => named.filter((player) => !this.clients.some((client) => client.player === player));
		const up = () => this.server !== undefined && this.clients.length >= count && missing().length === 0;
		const short = this.launching !== undefined && count > this.launching;
		if (short && !up()) return { ready: false, reason: `it was started with ${this.launching} client(s)` };
		await this.waitFor(() => up() || !this.live || missing().some((player) => !this.mayCome(player)));
		if (!this.live) return { ready: false, reason: this.ended };
		if (up()) {
			const first = count > 0 ? await this.peer("client") : undefined;
			return first instanceof Session ? { ready: true, player: first.player } : { ready: true };
		}
		const [lost] = missing();
		if (this.server && lost !== undefined) return { ready: false, reason: this.absence(lost) };
		const absent = count - this.clients.length;
		const waitedFor = [this.server ? "" : "the server", absent > 0 ? `${absent} of ${count} client(s)` : ""];
		return { ready: false, reason: `${waitedFor.filter(Boolean).join(" and ")} hasn't connected` };
	}

	/** Ends it from inside, which is the only place Studio allows that, and returns why if it's still going. */
	async stop(): Promise<string | undefined> {
		if (this.closing) return `it is already closing, but ${this.remains()}`;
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
			this.live ? `stop requested, but after ${STOP_TIMEOUT_MS / 1000}s ${this.remains()}` : undefined,
		);
		return Promise.race([refused, finished]);
	}

	private remains(): string {
		if (this.links.size > 0) return `${this.links.size} of its DataModels are still open`;
		return this.closing ? "Studio hasn't returned to Edit mode" : "the playtest is still running";
	}

	private changed(): void {
		for (const watcher of [...this.watchers]) watcher();
	}

	/** Until it's so, or nobody else is coming. Asked again after each wait, because a reconnecting DataModel moves the deadline. */
	private async waitFor(done: () => boolean | undefined, signal?: AbortSignal): Promise<void> {
		while (!done() && Date.now() < this.upBy) await this.until(done, this.upBy - Date.now(), signal);
	}

	private until(done: () => boolean | undefined, timeoutMs: number, signal?: AbortSignal): Promise<void> {
		if (done()) return Promise.resolve();
		return new Promise((resolve) => {
			const finish = () => {
				signal?.removeEventListener("abort", finish);
				clearTimeout(timer);
				this.watchers.delete(watcher);
				resolve();
			};
			const watcher = () => {
				if (done()) finish();
			};
			const timer = setTimeout(finish, timeoutMs);
			signal?.addEventListener("abort", finish);
			this.watchers.add(watcher);
		});
	}
}
