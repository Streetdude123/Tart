/** Without the space around its lines. */
const MIN_BLOCK_CHARS = 300;
/** Lines enough for the last 200,000 characters or so. */
const MAX_COUNTED = 5_000;

function hashOf(line: string): number {
	let hash = 0x811c9dc5;
	for (let at = 0; at < line.length; at += 1) hash = Math.imul(hash ^ line.charCodeAt(at), 0x01000193);
	// Mixed once more, since the hashes of lines are added up.
	return Math.imul(hash ^ (hash >>> 15), 0x2c1b3c6d);
}

/** For each line, the shortest run of lines from it that makes a block. Any longer block begins with one of these. */
function blocksIn(luau: string): { blocks: Set<number>; whole: number } {
	const lines: { hash: number; chars: number }[] = [];
	const blocks = new Set<number>();
	let [whole, hash, chars, from] = [0, 0, 0, 0];
	for (const raw of luau.split("\n")) {
		const text = raw.trim();
		if (text === "") continue;
		const line = { hash: hashOf(text), chars: text.length };
		lines.push(line);
		whole = (whole + line.hash) | 0;
		hash = (hash + line.hash) | 0;
		chars += line.chars;
		for (; chars >= MIN_BLOCK_CHARS; from += 1) {
			blocks.add(hash);
			hash = (hash - lines[from]!.hash) | 0;
			chars -= lines[from]!.chars;
		}
	}
	return { blocks, whole };
}

/** Counts the snippets that had each block of Luau. It keeps hashes only, and only the newest, in half a megabyte. */
export class SentBlocks {
	private readonly counts = new Map<number, number>();

	/** How many snippets have had the block that most had, this one included. One that comes again unchanged is a rerun, and isn't counted. */
	add(luau: string): number {
		const { blocks, whole } = blocksIn(luau);
		// The half keeps it apart from a block that is all of another snippet.
		if (this.count(whole + 0.5) > 1) return 0;
		let most = 0;
		for (const block of blocks) most = Math.max(most, this.count(block));
		this.forget();
		return most;
	}

	/** Never counts a block of this again. */
	leaveOut(luau: string): void {
		for (const block of blocksIn(luau).blocks) this.counts.set(block, Number.NEGATIVE_INFINITY);
		this.forget();
	}

	private count(hash: number): number {
		const before = this.counts.get(hash);
		// Put last again, to be forgotten last.
		if (before !== undefined) this.counts.delete(hash);
		const count = (before ?? 0) + 1;
		this.counts.set(hash, count);
		return count;
	}

	private forget(): void {
		let extra = this.counts.size - MAX_COUNTED;
		for (const hash of this.counts.keys()) {
			if (extra <= 0) return;
			this.counts.delete(hash);
			extra -= 1;
		}
	}
}
