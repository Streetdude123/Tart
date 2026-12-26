// Which of the plugin's modules a check used: the tools it called, whatever those require, and what its code named on `tart`.

import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

const ENTRY = "init.server.luau";
const TOOLS = "Tools/";
const REQUIRE = /\brequire\(((?:"[^"]+")|[\w.]+)\)/g;

/** Text of every module, by its path in the plugin. */
export function readPlugin(root) {
	const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => entry.name.endsWith(".luau"));
	return new Map(files.map((entry) => join(entry.parentPath, entry.name)).sort().map((path) => [relative(root, path).replaceAll("\\", "/"), readFileSync(path, "utf8").replaceAll("\r\n", "\n")]));
}

const withoutComments = (text) => text.replace(/--\[(=*)\[[\s\S]*?\]\1\]/g, "").replace(/--[^\n]*/g, "");
const parentOf = (path) => path.split("/").slice(0, -1).join("/");
const nameOf = (file) => (file.endsWith("/init.luau") ? parentOf(file) : file.replace(/\.luau$/, "")).split("/").at(-1);

/** What each text of a module says of itself: builds that are compared differ in few of them. */
const known = new Map();

export class PluginGraph {
	#modules = new Map();
	/** Modules nobody requires by a path that can be read here, so anything may use them. */
	loose = [];

	constructor(files) {
		const names = [...files.keys()].join("\n");
		for (const [file, text] of files) {
			const key = [file, names, text].join("\n");
			if (!known.has(key)) known.set(key, this.#read(file, withoutComments(text), files));
			this.#modules.set(file, known.get(key));
		}
		const used = new Set([...this.#modules.values()].flatMap(({ needs, offers }) => [...needs, ...offers.values()]));
		this.loose = [...this.#modules.keys()].filter((file) => file !== ENTRY && !file.startsWith(TOOLS) && !used.has(file));
	}

	#read(file, text, files) {
		const self = file === ENTRY ? "" : file.replace(/(\/init)?\.luau$/, "");
		const find = (path) => [`${path}.luau`, `${path}/init.luau`].find((each) => files.has(each));
		const needs = new Set();
		/** What it only hands out under a name: used by whoever says that name. */
		const offers = new Map();
		const unread = [];
		for (const [whole, before, asked] of text.matchAll(new RegExp(`^(.*?)${REQUIRE.source}`, "gm"))) {
			const steps = asked.startsWith('"') ? asked.slice(1, -1).split("/") : asked.split(".");
			let at = { script: self, "@self": self, root: parentOf(self), ".": parentOf(self), home: "" }[steps[0]];
			for (const step of at === undefined ? [] : steps.slice(1)) at = step === "Parent" ? parentOf(at) : [at, step].filter(Boolean).join("/");
			const module = at !== undefined && find(at);
			if (!module) {
				unread.push(whole.trim());
				continue;
			}
			const field = /^\s+(\w+) = $/.exec(before)?.[1];
			const local = /^\s*local (\w+)(?:: \w+)? = $/.exec(before)?.[1];
			const names = field ? [field] : local && this.#onlyOffered(text, local);
			if (names) for (const name of names) offers.set(name, module);
			else needs.add(module);
		}
		const tool = file.startsWith(TOOLS) ? /\bname = "(\w+)"/.exec(text)?.[1] : undefined;
		return { needs, offers, unread, tool, says: new Set([...text.replace(REQUIRE, "").matchAll(/["'.](\w+)/g)].map(([, name]) => name)) };
	}

	/** The fields that `local` is put in, if a table's fields are all it's used for. */
	#onlyOffered(text, local) {
		const [says, declares, puts] = [`(?<![\\w."'])${local}\\b(?!["'])`, `^\\s*local ${local}\\b`, `^\\t+(\\w+) = ${local}(?:\\.\\w+)?,$`].map((pattern) => new RegExp(pattern));
		const uses = text.split("\n").filter((line) => says.test(line) && !declares.test(line));
		const fields = uses.map((line) => puts.exec(line)?.[1]);
		return uses.length > 0 && fields.every(Boolean) ? fields : undefined;
	}

	get tools() {
		return [...this.#modules.values()].flatMap(({ tool }) => tool ?? []);
	}

	/** Requires that name no module here. */
	get unread() {
		return [...this.#modules].flatMap(([file, { unread }]) => unread.map((line) => `${file}: ${line}`));
	}

	/** The words that decide what `used` finds. */
	get words() {
		return new Set([...this.#modules.values()].flatMap(({ tool, offers }) => [...(tool ? [tool] : []), ...offers.keys()]));
	}

	/** Every module that code with these words in it can have run. */
	used(words) {
		const used = new Set();
		const queue = [ENTRY, ...this.loose, ...[...this.#modules].filter(([, { tool }]) => words.has(tool)).map(([file]) => file)];
		for (;;) {
			while (queue.length > 0) {
				const file = queue.pop();
				if (used.has(file)) continue;
				used.add(file);
				queue.push(...this.#modules.get(file).needs);
			}
			for (const from of used) {
				for (const [name, module] of this.#modules.get(from).offers) {
					if (!used.has(module) && (words.has(name) || [...used].some((file) => this.#modules.get(file).says.has(name)))) queue.push(module);
				}
			}
			if (queue.length === 0) return used;
		}
	}

	/** Modules mentioned by file name, as `Query.luau` is by the check that reads its list. */
	named(text) {
		return [...this.#modules.keys()].filter((file) => new RegExp(`\\b${nameOf(file)}\\.luau\\b`).test(text));
	}
}
