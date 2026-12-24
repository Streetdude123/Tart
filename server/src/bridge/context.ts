/**
 * The context a timeline's events share.
 *
 * It lives here, on the server, because there is nowhere else it could. The edit DataModel, the
 * test server and each test client are separate processes running separate copies of the plugin;
 * the socket back to Gizmo is the only thing all of them can touch. That also makes this the one
 * place that sees every write, so the ordering it records is the real one.
 */

export interface ContextWrite {
	at: number;
	from: string;
	key: string;
}

const MAX_WRITES = 500;
const MAX_NOTES = 300;

export class SharedContext {
	private values = new Map<string, { value: unknown; seq: number }>();
	private writes: ContextWrite[] = [];
	private notes: string[] = [];
	/** The version of every value: two copies of the context agree on the newer write by comparing it. Starts at the clock so a restart never goes back. */
	private seq = Date.now();
	private clearedAt?: number;

	set(key: string, value: unknown, from: string, at: number): number {
		this.values.set(key, { value, seq: ++this.seq });
		if (this.writes.length < MAX_WRITES) {
			this.writes.push({ key, from, at: at > 0 ? at : Date.now() / 1000 });
		}
		return this.seq;
	}

	get(key: string): unknown {
		return this.values.get(key)?.value;
	}

	note(text: string): void {
		if (this.notes.length < MAX_NOTES) this.notes.push(text);
	}

	clear(): number {
		this.values.clear();
		this.writes = [];
		this.notes = [];
		this.clearedAt = ++this.seq;
		return this.seq;
	}

	/** The broadcasts that bring any copy up to date. */
	history(): { method: "ctx/set" | "ctx/clear"; params: object }[] {
		const sets = [...this.values].map(([key, entry]) => ({ method: "ctx/set" as const, params: { key, ...entry } }));
		return this.clearedAt === undefined ? sets : [{ method: "ctx/clear", params: { seq: this.clearedAt } }, ...sets];
	}

	snapshot(): { values: Record<string, unknown>; writes: ContextWrite[]; notes: string[] } {
		return {
			values: Object.fromEntries([...this.values].map(([key, { value }]) => [key, value])),
			// Sorted by the stamp each context took at the moment it wrote, so a client's write that
			// arrived late still reads in the order it actually happened.
			writes: [...this.writes].sort((a, b) => a.at - b.at),
			notes: [...this.notes],
		};
	}
}
