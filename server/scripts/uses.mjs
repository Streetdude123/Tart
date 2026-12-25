// What each test file loads, starts or reads, found from the paths that are written in the code.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO = fileURLToPath(new URL("../..", import.meta.url));
const PLUGIN = "src/plugin";
/** The only loader in tests/ that follows a module's own requires. The other one gives it what the test names. */
const REQUIRER = "tests/sim/DataModel.luau";
const CODE = /\.(ts|mjs|luau)$/;
const TEST = /^(tests\/[^/]+\.spec\.luau|server\/src\/.+\.test\.ts|server\/scripts\/test-[^/]+\.mjs)$/;
const DECLARATION = /^(?:export )?(?:default )?(?:async )?(?:function\*?|class|const|let|interface|type) +(\w+)/;
const HOLE = /\$?\{[^}]*\}/;

export const isTest = (file) => TEST.test(file);

/** The paths that a git command lists with -z. */
export const listed = (...args) =>
	execFileSync("git", ["-c", "core.safecrlf=false", ...args, "-z"], { cwd: REPO, encoding: "utf8", maxBuffer: 1 << 26 }).split("\0").filter(Boolean);

/** Deleted ones too: what still names them is what they can break. */
export const trackedFiles = () => [
	...new Set([...listed("ls-files", "--cached", "--others", "--exclude-standard"), ...listed("diff", "--name-only", "--no-renames", "--diff-filter=D", "HEAD")]),
];

export class Uses {
	#files;
	#texts = new Map();
	#parts = new Map();
	#uses = new Map();
	#folders = new Map();
	#found = new Map();

	constructor(files) {
		this.#files = new Set(files);
		for (const file of files) {
			for (let folder = posix.dirname(file); folder !== "."; folder = posix.dirname(folder)) {
				if (!this.#folders.has(folder)) this.#folders.set(folder, []);
				this.#folders.get(folder).push(file);
			}
		}
	}

	/** Everything `test` can reach, itself included, what of that it loads into its own process, and whether it starts or reads other code. */
	of(test) {
		if (this.#found.has(test)) return this.#found.get(test);
		const files = new Set();
		const loaded = new Set();
		const seen = new Set();
		const required = [];
		let startsPrograms = false;
		const waiting = [{ file: test, isLoaded: true }];
		while (waiting.length > 0) {
			const { file, name, isLoaded } = waiting.pop();
			const key = `${file}#${name ?? ""}#${isLoaded}`;
			if (seen.has(key)) continue;
			seen.add(key);
			files.add(file);
			if (isLoaded) loaded.add(file);
			for (const use of this.#usesOf(file, name)) {
				startsPrograms ||= use.isPath && /^server\/scripts\/.*\.mjs$/.test(file) && CODE.test(use.file);
				(use.isRequired && !files.has(REQUIRER) ? required : waiting).push({ ...use, isLoaded: isLoaded && !use.isPath });
			}
			if (files.has(REQUIRER) || !this.#files.has(REQUIRER)) waiting.push(...required.splice(0));
		}
		const found = { files, loaded, startsPrograms };
		this.#found.set(test, found);
		return found;
	}

	/** Whether a test in `file` can be called something with `text` in it. A name that is put together while it runs always can. */
	mayNameTest(file, text) {
		const wanted = text.toLowerCase();
		for (const [, first] of this.#text(file).matchAll(/(?<![.\w])(?:test|it|describe)(?:\.\w+)?\(\s*("(?:[^"\\\n]|\\.)*"|[^\s])/g)) {
			if (first[0] !== '"' || JSON.parse(first).toLowerCase().includes(wanted)) return true;
		}
		return false;
	}

	#text(file) {
		if (!this.#texts.has(file)) this.#texts.set(file, CODE.test(file) && existsSync(join(REPO, file)) ? readFileSync(join(REPO, file), "utf8").replaceAll("\r\n", "\n") : "");
		return this.#texts.get(file);
	}

	/** What runs whenever `file` is loaded, and each top-level declaration apart: an importer of one doesn't start what the others do. */
	#partsOf(file) {
		if (this.#parts.has(file)) return this.#parts.get(file);
		const parts = new Map([["", ""]]);
		let current = "";
		for (const line of this.#text(file).split("\n")) {
			const name = file.endsWith(".luau") ? undefined : DECLARATION.exec(line)?.[1];
			if (name) current = name;
			else if (/^\S/.test(line) && !/^[)}\]/*]/.test(line)) current = "";
			parts.set(current, `${parts.get(current) ?? ""}${line}\n`);
		}
		this.#parts.set(file, parts);
		return parts;
	}

	#usesOf(file, name) {
		const key = `${file}#${name ?? ""}`;
		if (!this.#uses.has(key)) this.#uses.set(key, this.#findUses(file, name));
		return this.#uses.get(key);
	}

	#findUses(file, name) {
		const parts = this.#partsOf(file);
		if (name === undefined || !parts.has(name)) return [...parts.values()].flatMap((part) => this.#usesIn(file, part));
		const own = parts.get(name);
		const words = new Set(own.match(/\w+/g));
		const mentioned = [...parts.keys()].filter((other) => other !== "" && other !== name && words.has(other));
		return [...this.#usesIn(file, parts.get("")), ...this.#usesIn(file, own), ...mentioned.map((other) => ({ file, name: other }))];
	}

	#usesIn(file, code) {
		const isLuau = file.endsWith(".luau");
		// Splitting at every quote finds what is between two of them without having to pair them up.
		const segments = code.replace(/^import type .*$/gm, "").split(/["'`]/);
		const uses = [];
		const add = (found, isPath, names) => {
			for (const target of found) uses.push(...(names ? names.map((name) => ({ file: target, name, isPath })) : [{ file: target, isPath }]));
		};
		const roots = isLuau ? [] : segments.filter((segment) => /^\.\.?\/[\w./-]*\/\$\{\w+\}\.js$/.test(segment)).map((segment) => segment.split("$")[0]);
		const loaded = new Set();
		let joined = [];
		segments.forEach((text, index) => {
			const segment = text.replace(/\?.*$/, "").replace(/^@self\//, "./");
			const before = segments[index - 1] ?? "";
			if (!/^,\s*$/.test(segment)) {
				if (!/^,\s*$/.test(before)) joined = [];
				joined.push(segment);
			}
			if (!/^[\w@.$/{}-]+$/.test(segment)) return;
			const isImport = /(\bfrom|\bimport|\bimport\(|new URL\()\s*$/.test(before);
			if (isImport) return add(this.#resolve(file, segment), false, importedNames(before));
			for (const root of roots) {
				const found = this.#resolve(file, `${root}${segment}.js`);
				if (found.length > 0) loaded.add(root);
				add(found, false);
			}
			const isNamed = isLuau ? /load\w*\($/i.test(before) : /\bjoin\(.*, $/.test(before) && segments[index + 1]?.startsWith(")");
			if (isNamed || /[/.]/.test(segment)) add(this.#resolve(file, segment), !isLuau);
			else add(this.#documents(segment), !isLuau);
			if (joined.length > 1) add(this.#resolve(file, joined.join("/")), !isLuau);
		});
		for (const root of roots) if (!loaded.has(root)) add(this.#resolve(file, root), false);
		if (file.startsWith(`${PLUGIN}/`)) for (const [, target] of code.matchAll(/\brequire\(([^()]+)\)/g)) uses.push(...this.#pluginModules(target).map((module) => ({ file: module, isRequired: true })));
		return uses;
	}

	/** The files a written path can mean, seen from the file, the repository, the server or the plugin. */
	#resolve(file, written) {
		const [path, ...rest] = written.replace(new RegExp(`^${HOLE.source}/`), "").split(HOLE);
		if (path === "" || /^[./]+$/.test(path)) return [];
		const isLuau = file.endsWith(".luau");
		const bases = [posix.dirname(file), "", "server", isLuau ? PLUGIN : "server/dist"];
		// Folders that tests make have a "server" as well, so a lone name is never one at the root.
		if (!isLuau && !/[/.]/.test(path)) bases.splice(1, 1);
		const found = new Set();
		for (const base of /^\.\.?\//.test(path) ? bases.slice(0, 1) : bases) {
			const target = posix.join(base, path).replace(/^server\/dist(?=\/|$)/, "server/src");
			for (const name of rest.length > 0 ? this.#startingWith(target) : this.#at(target.replace(/\/$/, ""))) found.add(name);
		}
		return [...found];
	}

	/** The loaders name the plugin's folder and add what they are given, which is written where they are called. */
	#startingWith(target) {
		return target === `${PLUGIN}/` ? [] : [...this.#files].filter((file) => file.startsWith(target));
	}

	#at(target) {
		const files = [target, `${target}.luau`, `${target}.mjs`, `${target}/init.luau`, target.replace(/\.js$/, ".ts")].filter((name) => this.#files.has(name));
		return files.length > 0 ? files : this.#under(target);
	}

	#under(folder) {
		return this.#folders.get(folder) ?? [];
	}

	/** A single word is only taken for a folder that has no code in it, or every "server" would be one. */
	#documents(word) {
		const files = this.#under(word);
		return files.some((file) => CODE.test(file)) ? [] : files;
	}

	/** Matched by how the path ends, as it can start at any variable. One that names no module can be any of them. */
	#pluginModules(target) {
		const end = target.split(".").filter((part) => !["script", "Parent"].includes(part)).slice(target.startsWith("script") ? 0 : 1).join("/");
		const modules = this.#under(PLUGIN);
		return end === "" ? modules : modules.filter((file) => file.endsWith(`/${end}.luau`) || file.endsWith(`/${end}/init.luau`));
	}
}

/** The names in `import { a, b as c } from` or `const { a } = await import(`, when it takes only some. */
function importedNames(before) {
	const list = /(?:import|const)\s*\{([^{}]*)\}\s*(?:from|=\s*await import\()\s*$/.exec(before)?.[1];
	return list?.split(",").map((item) => item.trim().split(/\s+as\s+|\s*:\s*/)[0]).filter(Boolean);
}
