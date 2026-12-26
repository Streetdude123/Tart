/**
 * The context a timeline's events share.
 *
 * It lives here, on the server, because there is nowhere else it could. The edit DataModel, the
 * test server and each test client are separate processes running separate copies of the plugin,
 * and this server is the only thing all of them reach. That also makes this the one place that sees
 * every write, so the ordering it records is the real one.
 */

import { mergeChange } from "./merge.js";

export interface ContextWrite {
	at: number;
	from: string;
	key: string;
}

const MAX_WRITES = 500;
const MAX_NOTES = 300;

export class SharedContext {
	private values = new Map<string, { value: unknown; seq: number; from: string }>();
	private writes: ContextWrite[] = [];
	private notes: string[] = [];
	/** Each field that two contexts changed at once, with the first time and how often it happened. */
	private clashes = new Map<string, { note: string; times: number }>();
	private notesLost = 0;
	private writesLost = 0;
	/** The version of every value: two copies of the context agree on the newer write by comparing it. Starts at the clock so a restart never goes back. */
	private seq = Date.now();
	private clearedAt?: number;
	private readonly met = new Set<string>();
	private waiting: (() => void)[] = [];

	set(key: string, value: unknown, from: string): number {
		this.values.set(key, { value, seq: ++this.seq, from });
		if (this.writes.length < MAX_WRITES) this.writes.push({ key, from, at: Date.now() / 1000 });
		else this.writesLost += 1;
		return this.seq;
	}

	/**
	 * A table changed in place, from what it `was` when its writer got it. What others changed in it since stays. `merged` when the
	 * value is no longer the one the writer has.
	 */
	change(key: string, was: unknown, value: unknown, from: string): { seq: number; value: unknown; merged: boolean } {
		const held = this.values.get(key);
		if (!held) return { seq: this.set(key, value, from), value, merged: false };
		const { value: whole, isMerged, clashes } = mergeChange(was, value, held.value, `ctx.${key}`);
		for (const { path, kept, lost } of clashes) {
			const known = this.clashes.get(path);
			if (known) known.times += 1;
			else this.clashes.set(path, { times: 1, note: `[${from}] ${held.from} changed ${path} at the same time: ${kept} was kept, and ${held.from}'s ${lost} is lost` });
		}
		return { seq: this.set(key, whole, from), value: whole, merged: isMerged };
	}

	note(text: string): void {
		if (this.notes.length < MAX_NOTES) this.notes.push(text);
		else this.notesLost += 1;
	}

	clear(): number {
		this.values.clear();
		this.writes = [];
		this.notes = [];
		this.clashes.clear();
		this.notesLost = 0;
		this.writesLost = 0;
		this.letGo();
		this.clearedAt = ++this.seq;
		return this.seq;
	}

	/** Calls `go` once `of` contexts have come here, or when the next timeline clears this one away. */
	meet(who: string, of: number, go: () => void): void {
		this.met.add(who);
		this.waiting.push(go);
		if (this.met.size >= of) this.letGo();
	}

	private letGo(): void {
		const { waiting } = this;
		this.waiting = [];
		this.met.clear();
		for (const go of waiting) go();
	}

	/** The broadcasts that bring any copy up to date. */
	history(): { method: "ctx/set" | "ctx/clear"; params: object }[] {
		const sets = [...this.values].map(([key, entry]) => ({ method: "ctx/set" as const, params: { key, value: entry.value, seq: entry.seq } }));
		return this.clearedAt === undefined ? sets : [{ method: "ctx/clear", params: { seq: this.clearedAt } }, ...sets];
	}

	snapshot(): { values: Record<string, unknown>; writes: ContextWrite[]; notes: string[] } {
		return {
			values: Object.fromEntries([...this.values].map(([key, { value }]) => [key, value])),
			writes: [...this.writes],
			notes: [
				...this.notes,
				...[...this.clashes.values()].map(({ note, times }) => (times > 1 ? `${note} (the first of ${times} times)` : note)),
				...(this.notesLost > 0 ? [`... and ${this.notesLost} more notes and lines, past the ${MAX_NOTES} a timeline keeps`] : []),
				...(this.writesLost > 0 ? [`... only the first ${MAX_WRITES} of ${MAX_WRITES + this.writesLost} ctx writes are listed; the values are the last ones`] : []),
			],
		};
	}
}
