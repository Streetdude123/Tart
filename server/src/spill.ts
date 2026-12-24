export const DEFAULT_MAX_RETURN_CHARS = 8_000;
export const MAX_ALLOWED_RETURN_CHARS = 60_000;
const DEFAULT_MAX_SPILLS = 20;
const MAX_HELD_CHARS = 32_000_000;
const DEFAULT_SLICE_LIMIT = 8_000;
const LONG_LINE = 400;
const MATCH_MARGIN = 120;

export interface CapResult {
	text: string;
	truncated: boolean;
	spillId?: string;
}

export interface ReadSpillOptions {
	offset?: number;
	limit?: number;
	grep?: string;
}

/** The lines (or, in a line too long to repeat, the stretches) of `text` that match, each with where it is. */
function grepText(text: string, pattern: string): string[] {
	let matcher: RegExp;
	try {
		matcher = new RegExp(pattern, "gi");
	} catch {
		matcher = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
	}
	const found: string[] = [];
	let lineStart = 0;
	for (const [index, line] of text.split("\n").entries()) {
		let shownTo = -1;
		for (const match of line.matchAll(matcher)) {
			if (line.length <= LONG_LINE) {
				found.push(`${index + 1}: ${line.trimEnd()}`);
				break;
			}
			if (match.index < shownTo) continue;
			const from = Math.max(0, match.index - MATCH_MARGIN);
			shownTo = match.index + match[0].length + MATCH_MARGIN;
			found.push(`@${lineStart + from}: ${line.slice(from, shownTo)}`);
		}
		lineStart += line.length + 1;
	}
	return found;
}

/**
 * Holds the last few oversized replies in memory, so a runaway dump never reaches the model whole.
 * Not on disk: every Gizmo process counts its ids from r1, and a shared folder let them overwrite
 * each other's.
 */
export class SpillStore {
	private readonly entries = new Map<string, string>();
	private heldChars = 0;
	private counter = 0;

	constructor(private readonly maxEntries: number = DEFAULT_MAX_SPILLS) {}

	write(fullText: string): string {
		this.counter += 1;
		const id = `r${this.counter}`;
		this.entries.set(id, fullText);
		this.heldChars += fullText.length;
		this.evict();
		return id;
	}

	cap(text: string, maxChars: number = DEFAULT_MAX_RETURN_CHARS): CapResult {
		const limit = Math.max(256, Math.min(maxChars, MAX_ALLOWED_RETURN_CHARS));
		if (text.length <= limit) return { text, truncated: false };

		const spillId = this.write(text);
		return {
			text: `${text.slice(0, limit)}\n…[${limit}/${text.length} chars → gizmo.out("${spillId}",{offset:${limit}}) or {grep}]`,
			truncated: true,
			spillId,
		};
	}

	read(id: string, options: ReadSpillOptions = {}): { ok: boolean; text: string } {
		const full = this.entries.get(id);
		if (full === undefined) {
			const kept = [...this.entries.keys()];
			return { ok: false, text: `No clipped reply "${id}".${kept.length > 0 ? ` Kept: ${kept.join(", ")}` : ""}` };
		}

		const limit = Math.max(1, Math.min(options.limit ?? DEFAULT_SLICE_LIMIT, MAX_ALLOWED_RETURN_CHARS));
		if (options.grep) {
			const found = grepText(full, options.grep);
			if (found.length === 0) return { ok: true, text: `(nothing matched "${options.grep}")` };
			const joined = found.join("\n");
			if (joined.length <= limit) return { ok: true, text: joined };
			return { ok: true, text: `${joined.slice(0, limit)}\n…[first ${limit} chars of ${found.length} matches]` };
		}

		const offset = Math.max(0, Math.min(options.offset ?? 0, full.length));
		const end = Math.min(offset + limit, full.length);
		const slice = full.slice(offset, end);
		return { ok: true, text: end < full.length ? `${slice}\n…[${end}/${full.length} chars → {offset:${end}}]` : slice };
	}

	private evict(): void {
		for (const [id, text] of this.entries) {
			const overBudget = this.entries.size > this.maxEntries || (this.heldChars > MAX_HELD_CHARS && this.entries.size > 1);
			if (!overBudget) return;
			this.entries.delete(id);
			this.heldChars -= text.length;
		}
	}
}

export const defaultSpillStore = new SpillStore();
