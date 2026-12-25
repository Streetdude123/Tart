import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const DIST = dirname(fileURLToPath(import.meta.url));
const SOURCE = join(DIST, "..", "src");
const TESTS = /\.test(ing)?\.[jt]s$/;
const UNREADABLE = "unknown";

interface ReadFile {
	mtimeMs: number;
	size: number;
	digest: string;
}

function listFiles(root: string, extension: string): string[] {
	return readdirSync(root, { withFileTypes: true, recursive: true })
		.filter((entry) => entry.isFile() && entry.name.endsWith(extension) && !TESTS.test(entry.name))
		.map((entry) => join(entry.parentPath, entry.name))
		.sort();
}

/**
 * Identifies a build by what its files say, so rebuilding the same source is the same build. A file
 * is only read again once its time or size moved, which keeps a repeated check to a few stats.
 */
export class Build {
	private readonly read = new Map<string, ReadFile>();
	private readonly startedAs: string;
	private previous: string;

	constructor(private readonly root: string) {
		this.startedAs = this.stamp();
		this.previous = this.startedAs;
	}

	get runningStamp(): string {
		return this.startedAs;
	}

	stamp(): string {
		try {
			const hash = createHash("sha256");
			for (const path of listFiles(this.root, ".js")) hash.update(`${relative(this.root, path)}\0${this.digest(path)}\0`);
			return hash.digest("hex").slice(0, 16);
		} catch {
			return UNREADABLE; // a rebuild can delete files mid-scan
		}
	}

	/** Call repeatedly: true once a different build is on disk and has stopped changing between two calls. */
	isReplaced(): boolean {
		const stamp = this.stamp();
		const settled = stamp === this.previous;
		this.previous = stamp;
		return settled && stamp !== this.startedAs && stamp !== UNREADABLE;
	}

	private digest(path: string): string {
		const { mtimeMs, size } = statSync(path);
		const known = this.read.get(path);
		if (known && known.mtimeMs === mtimeMs && known.size === size) return known.digest;
		const digest = createHash("sha256").update(readFileSync(path)).digest("hex");
		this.read.set(path, { mtimeMs, size, digest });
		return digest;
	}
}

export const build = new Build(DIST);

/** True when this process runs the build on disk and that build is newer than every source file. */
export function runsLatestSource(): boolean {
	if (build.runningStamp === UNREADABLE || build.stamp() !== build.runningStamp) return false;
	const newest = (paths: string[]) => Math.max(...paths.map((path) => Math.floor(statSync(path).mtimeMs)));
	try {
		return newest(listFiles(SOURCE, ".ts")) <= newest(listFiles(DIST, ".js"));
	} catch {
		return false;
	}
}
