import { randomUUID } from "node:crypto";
import type { LinkedSocket } from "./links.js";
import { Playtest } from "./playtest.js";
import type { Session } from "./session.js";

/**
 * One Studio window's playtests. There can be several: Studio links the next one's DataModels while the last one's game
 * is still shutting down, and a person can start one beside Tart's. Each DataModel says which it is part of.
 */
export class Playtests {
	private open: Playtest[] = [];
	/** The last that Tart started, running or over. */
	started?: Playtest;
	/** The last that was more than a guess, running or over. */
	private latest?: Playtest;

	/** Those still going, the latest first. */
	get live(): Playtest[] {
		this.open = this.open.filter((test) => test.live);
		return this.open;
	}

	/** The one that calls and questions are about: Tart's own before a person's, and one on its way out last. */
	get current(): Playtest | undefined {
		const { live } = this;
		const staying = live.filter((test) => !test.closing);
		return staying.find((test) => test.byTart) ?? staying[0] ?? live[0] ?? this.latest;
	}

	get(id: string): Playtest | undefined {
		return this.live.find((test) => test.id === id);
	}

	/** The one that a request names, running or over, or the current one for a request that names none. */
	about(id: string | undefined): Playtest | undefined {
		if (id === undefined) return this.current;
		return this.get(id) ?? [this.started, this.latest].find((test) => test?.id === id);
	}

	/** Tart starts one, or the window says it is still inside one that Tart started. */
	start(id: string = randomUUID()): Playtest {
		this.started = this.begin(true, id);
		return this.started;
	}

	/** Where a DataModel belongs that Studio has just linked and that hasn't said which test it is part of. */
	arriving(): Playtest {
		const { current } = this;
		return current?.live && !current.closing ? current : this.begin(false);
	}

	/** It has said so. */
	place(socket: LinkedSocket, id: string): void {
		socket.isNamed = true;
		const known = this.get(id);
		if (known) return known.link(socket);
		if (socket.test.live && socket.test.id === undefined) socket.test.id = id;
		else this.begin(false, id).link(socket);
		this.latest = socket.test;
	}

	/** It says hello. */
	join(socket: LinkedSocket, peer: Session, uptimeSeconds = 0): void {
		const { test, isNamed } = socket;
		// One that already said hello has only lost its own socket.
		if (peer.role === "server" && !isNamed && !socket.peer && (test.server || test.closing)) this.replace(test, socket);
		socket.peer = peer;
		peer.link = socket;
		socket.test.join(peer, uptimeSeconds);
	}

	/** A plugin that can't name its test takes a window to run one at a time, so with a second server the one before is over. Clients are linked after theirs. */
	private replace(before: Playtest, server: LinkedSocket): void {
		const next = (this.latest = this.begin(false));
		for (const socket of before.linkedFrom(server)) {
			const { peer } = socket;
			if (peer) before.leave(peer);
			next.link(socket);
			if (peer) next.join(peer, 0);
		}
		before.end("a newer playtest took its place");
	}

	/** The window is back, and has yet to name the DataModels it has linked. `used` is what Relay.Players gives for each test. */
	resume(used: Record<string, number[]> | []): void {
		// A plugin from before 2026-12-25 sends one list, and Luau an empty table as one.
		const tests = Object.entries(Array.isArray(used) ? {} : used).map(([id, players]) => ({ test: this.get(id) ?? this.begin(false, id), players }));
		for (const { test, players } of tests.length > 0 ? tests : [{ test: this.arriving(), players: [] }]) test.resume(players);
	}

	linked(): void {
		for (const test of this.live) test.linked();
	}

	end(reason: string): void {
		for (const test of this.live) test.end(reason);
	}

	describe(test: Playtest | undefined): string | undefined {
		if (!test?.live) return undefined;
		const others = this.live.length - 1;
		return test.describe() + (others > 0 ? `; ${others} other playtest${others > 1 ? "s" : ""} still open` : "");
	}

	private begin(byTart: boolean, id?: string): Playtest {
		const test = new Playtest(byTart, id);
		this.open.unshift(test);
		if (id !== undefined) this.latest = test;
		return test;
	}
}
