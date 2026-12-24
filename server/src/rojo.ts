import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** The names from the service down: a name can hold a dot, so a dotted path can't be taken apart again. */
export type Names = string[];

export function isNames(value: unknown): value is Names {
	return Array.isArray(value) && value.every((name) => typeof name === "string");
}

/** One script as Studio currently has it. */
export interface ScriptHash {
	path: Names;
	className: string;
	hash: number;
}

export interface Drift {
	path: string;
	file?: string;
	problem: "differs" | "not on disk" | "not in studio";
}

interface Mount {
	/** DataModel path segments the mount sits at. */
	prefix: string[];
	dir: string;
}

/**
 * FNV-1a, 32-bit. Not a checksum anyone should trust for security, but this only ever compares a
 * file against itself, and it's short enough to reimplement exactly in Luau — which matters more
 * than the hash being good, since both sides have to agree byte for byte.
 */
function fnv1a(text: string): number {
	let hash = 2166136261;
	// Luau's strings are bytes.
	for (const byte of Buffer.from(text)) {
		hash ^= byte;
		hash = Math.imul(hash, 16777619) >>> 0;
	}
	return hash;
}

/** Line endings and a trailing newline are the editor's business, not a real difference. */
function normalize(text: string): string {
	return text.replace(/\r\n/g, "\n").replace(/\s+$/, "");
}

const MODULE_SUFFIXES = [".luau", ".lua"];
const SUFFIXES: Record<string, string[]> = {
	ModuleScript: MODULE_SUFFIXES,
	// Without emitLegacyScripts, Rojo makes client and plugin files a Script too, and only its RunContext differs.
	Script: [".server", ".client", ".plugin", ""].flatMap((kind) => MODULE_SUFFIXES.map((suffix) => kind + suffix)),
	LocalScript: [".client.luau", ".client.lua"],
};

/** The Rojo project this process was started in: the one of its chat. Not the shared bridge's, which any chat may have started. */
export function findProject(): string | undefined {
	if (process.env.TART_PROJECT) return resolve(process.env.TART_PROJECT);

	let dir = process.cwd();
	for (;;) {
		const candidate = join(dir, "default.project.json");
		if (existsSync(candidate)) return candidate;
		const parent = dirname(dir);
		if (parent === dir) return undefined;
		dir = parent;
	}
}

/**
 * The `$path` mounts out of a Rojo project, which is all that's needed to answer "does Studio
 * still agree with the repo". Nothing else in the project file matters here.
 */
export class RojoMap {
	private readonly mounts: Mount[] = [];

	constructor(readonly projectPath: string) {
		const project = JSON.parse(readFileSync(projectPath, "utf8")) as Record<string, unknown>;
		this.collect(project.tree as Record<string, unknown> | undefined, []);
	}

	private collect(node: Record<string, unknown> | undefined, prefix: string[]): void {
		if (!node || typeof node !== "object") return;

		if (typeof node.$path === "string") {
			const dir = resolve(dirname(this.projectPath), node.$path);
			if (existsSync(dir) && statSync(dir).isDirectory()) this.mounts.push({ prefix, dir });
		}
		for (const [key, child] of Object.entries(node)) {
			if (key.startsWith("$")) continue;
			this.collect(child as Record<string, unknown>, [...prefix, key]);
		}
		// A mount inside another one is what Rojo syncs there.
		this.mounts.sort((a, b) => b.prefix.length - a.prefix.length);
	}

	get isEmpty(): boolean {
		return this.mounts.length === 0;
	}

	/** The disk file backing a DataModel path, or undefined when Rojo doesn't manage it. */
	fileFor(path: Names, className: string): string | undefined {
		// An instance can be called "..", and a file outside the project is not Rojo's.
		if (path.some((name) => /[\\/]|^\.*$/.test(name))) return undefined;
		for (const mount of this.mounts) {
			if (!startsWith(path, mount.prefix)) continue;

			const rest = path.slice(mount.prefix.length);
			const base = join(mount.dir, ...rest);
			for (const suffix of SUFFIXES[className] ?? MODULE_SUFFIXES) {
				if (existsSync(base + suffix)) return base + suffix;
				const init = join(base, `init${suffix}`);
				if (existsSync(init)) return init;
			}
			// A path inside a mount that has no file is drift, not someone else's business.
			return undefined;
		}
		return undefined;
	}

	private managed(path: Names): boolean {
		return this.mounts.some((mount) => startsWith(path, mount.prefix));
	}

	/** Every DataModel path Rojo would sync, so a file Studio never received shows up too. */
	private expected(): { path: Names; file: string }[] {
		const out: { path: Names; file: string }[] = [];
		for (const mount of this.mounts) walk(mount.dir, mount.prefix, out);
		return out;
	}

	/** `root` is what Studio looked under, so only the files that belong there are missed. */
	compare(scripts: ScriptHash[], root: Names = []): Drift[] {
		const drift: Drift[] = [];
		const seen = new Set<string>();

		for (const script of scripts) {
			if (!this.managed(script.path)) continue;
			seen.add(JSON.stringify(script.path));

			const file = this.fileFor(script.path, script.className);
			if (!file) {
				drift.push({ path: script.path.join("."), problem: "not on disk" });
				continue;
			}
			if (fnv1a(normalize(readFileSync(file, "utf8"))) !== script.hash) {
				drift.push({ path: script.path.join("."), file, problem: "differs" });
			}
		}

		for (const { path, file } of this.expected()) {
			if (seen.has(JSON.stringify(path)) || !root.every((name, index) => path[index] === name)) continue;
			drift.push({ path: path.join("."), file, problem: "not in studio" });
		}
		return drift;
	}
}

function startsWith(segments: string[], prefix: string[]): boolean {
	return prefix.length < segments.length && prefix.every((part, index) => segments[index] === part);
}

const SCRIPT_FILE = /^(.*?)(\.server|\.client|\.plugin)?\.luau?$/;

function walk(dir: string, prefix: string[], out: { path: Names; file: string }[]): void {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) {
			walk(full, [...prefix, entry.name], out);
			continue;
		}
		const match = SCRIPT_FILE.exec(entry.name);
		if (!match) continue;
		// init.luau names the folder it sits in, not a child of it.
		const path = match[1] === "init" ? prefix : [...prefix, match[1] ?? ""];
		if (path.length > 0) out.push({ path, file: full });
	}
}

/** The one project the calls asking for it come from, or why there is none. Read anew, since the bridge outlives many edits of it. */
export function rojoMap(projects: ReadonlySet<string>): RojoMap | string {
	const [path, ...others] = projects;
	if (path === undefined) {
		return "the chat that asked wasn't started in a Rojo project, so there are no files to go with Studio's scripts. Start it from the project folder, or set TART_PROJECT to the default.project.json";
	}
	if (others.length > 0) return `another chat is using this window from another project (${[...projects].join(", ")}); repeat this when its call is over`;
	try {
		const map = new RojoMap(path);
		return map.isEmpty ? `${path} syncs no folder` : map;
	} catch (err) {
		return `couldn't read ${path}: ${(err as Error).message}`;
	}
}
