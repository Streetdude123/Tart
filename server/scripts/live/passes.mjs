// Which checks still hold since they last passed, so a run can leave them out. A pass remembers what the check used, found by
// watching it: the functions that ran here and in the server, and the plugin's tools it called with all they require.
//
// A change is met with more checks rather than fewer. What nothing here can see is a change of Studio's own without a new
// version, and what an earlier check left behind other than by `run` or the list of stops; --full asks everything again.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { REPO, renameShared, rewireEntry } from "./build.mjs";
import { Cover } from "./cover.mjs";
import { PluginGraph, readPlugin } from "./plugin-graph.mjs";
import { effects, entryOf, holds, parse, slice } from "./slices.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..");
/** What tells what a check used. Once it tells it another way, no pass from before counts. */
const OWN = ["passes.mjs", "cover.mjs", "slices.mjs", "plugin-graph.mjs"].map((name) => join(HERE, name));
/** Whatever is wrong with what drives the run shows in any run, whichever checks it does. */
const DRIVES = join(HERE, "run.mjs");
const SERVER = "server/";
const CHECKS = "checks/";

const hash = (text) => createHash("sha256").update(text).digest("hex").slice(0, 20);
const plain = (text) => text.replaceAll("\r\n", "\n");
const read = (path) => plain(readFileSync(path, "utf8"));
/** With the line ends it has on disk, which V8 counts too. */
const readAsRun = (path) => readFileSync(path, "utf8");
const filesIn = (root, isWanted) => readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile() && isWanted(entry.name)).map((entry) => join(entry.parentPath, entry.name)).sort();
const slashed = (path) => path.replaceAll("\\", "/");

// Read as they are loaded: a run takes minutes, and they may be edited meanwhile.
const loadedScripts = new Map([...filesIn(HERE, (name) => name.endsWith(".mjs")), join(SCRIPTS, "harness.mjs")].filter((path) => !OWN.includes(path) && path !== DRIVES).map((path) => [slashed(relative(SCRIPTS, path)), readAsRun(path)]));
const format = hash(OWN.map(read).join("\n"));

/** Which Studio would open, without opening it. Undefined where this can't tell, and then nothing is remembered. */
export function installedStudio(folder = process.platform === "win32" ? join(process.env.LOCALAPPDATA, "Roblox", "Versions") : undefined) {
	if (!folder || !existsSync(folder)) return undefined;
	const programs = readdirSync(folder).map((name) => join(folder, name, "RobloxStudioBeta.exe")).filter(existsSync);
	return programs.length > 0 ? programs.map((path) => `${basename(dirname(path))} ${statSync(path).size}`).sort().join(", ") : undefined;
}

/** What the server is made of besides its own files: development tools show in what they build. */
function dependencies() {
	const { packages } = JSON.parse(read(join(REPO, "package-lock.json")));
	const used = Object.entries(packages).filter(([path, { dev }]) => path && !dev).map(([path, { version, integrity }]) => `${path} ${version} ${integrity}`);
	return [process.version, ...used].join("\n");
}

/** Everything a check can use, as it is now. */
export function readNow({ dist = join(REPO, "server", "dist"), plugin = join(REPO, "src", "plugin"), scripts = loadedScripts, findStudio = installedStudio } = {}) {
	const js = new Map([...scripts].map(([file, text]) => [CHECKS + file, text]));
	for (const path of filesIn(dist, (name) => name.endsWith(".js") && !/\.test(ing)?\.js$/.test(name))) js.set(SERVER + slashed(relative(dist, path)), readAsRun(path));
	const modules = readPlugin(plugin);
	modules.set("init.server.luau", rewireEntry(modules.get("init.server.luau"), 0, ""));
	const fixture = filesIn(join(HERE, "fixture"), () => true);
	const asked = [...filesIn(join(HERE, "probes"), (name) => name.endsWith(".luau")), ...filesIn(SCRIPTS, (name) => /^check-.*\.luau$/.test(name)), join(REPO, "tests", "studio-facts.json"), join(REPO, "server", "plugin-tools.json")];
	return {
		dist,
		studio: findStudio(),
		findStudio,
		js,
		modules,
		/** What every check goes through whole. */
		shared: new Map([
			["the fixture", hash(fixture.map((path) => `${relative(HERE, path)}\n${read(path)}`).join("\n"))],
			["the server's dependencies", hash(dependencies())],
			["how the test plugin is built", hash(renameShared.toString())],
		]),
		data: new Map([...new Set(asked)].map((path) => [slashed(relative(REPO, path)), read(path)])),
	};
}

const parsed = new Map();
const parseOnce = (text) => parsed.get(text) ?? parsed.set(text, parse(text)).get(text);

/** Data files that code reads: it says their name, and a probe's or a check script's also without what is around it. */
function dataFiles(now, text) {
	return [...now.data.keys()].filter((path) => {
		const name = basename(path);
		const short = name.replace(/\.luau$/, "").replace(/^check-/, "");
		return text.includes(name) || (name.endsWith(".luau") && [`"${short}"`, `'${short}'`, `\`${short}\``].some((quoted) => text.includes(quoted)));
	});
}

/** The functions V8 told of, by line, and whether each ran in what is now asked about. */
class Known {
	#files = new Map();

	/** Gives the keys of those that ran. */
	learn(now, counted, fileOf) {
		const ran = new Set();
		for (const [url, functions] of counted) {
			const file = fileOf(url);
			if (!now.js.has(file)) continue;
			const { lineAt } = parseOnce(now.js.get(file));
			const known = this.#files.get(file) ?? this.#files.set(file, new Map()).get(file);
			for (const [start, end, count] of functions) {
				const [from, to] = [lineAt(start), lineAt(end - 1)];
				// The first is the file itself, which runs when it's loaded.
				if (start === 0 || from === undefined || to === undefined) continue;
				known.set(`${from}-${to}`, { from, to });
				if (count > 0) ran.add(`${file}:${from}-${to}`);
			}
		}
		return ran;
	}

	files() {
		return [...this.#files.keys()];
	}

	functions(ran) {
		return new Map([...this.#files].map(([file, known]) => [file, [...known].map(([key, each]) => ({ ...each, ran: ran.has(`${file}:${key}`) }))]));
	}
}

/** What was seen to be used in some stretch of a run. */
class Use {
	ran = new Set();
	words = new Set();
	/** Server files, or `true` for all of them, that may have run in a process nobody could ask any more. */
	lost = new Set();
	inTest = false;

	static of(...uses) {
		const all = new Use();
		for (const use of uses) {
			for (const part of ["ran", "words", "lost"]) for (const each of use[part]) all[part].add(each);
			all.inTest ||= use.inTest;
		}
		return all;
	}
}

export class Passes {
	#file;
	#now;
	#graph;
	#passes = {};
	#texts = {};
	#cover;
	#known = new Known();
	#heard = [];
	#mentions;
	#always = new Use();
	#phase = new Use();
	#uses = new Map();
	#before = new Use();
	#current;
	#borrowed = new Set();

	/** `file` belongs to one worktree; what is in it is compared with `now` down to the text, so another build's pass never fits. */
	constructor(file, now = readNow()) {
		this.#file = file;
		this.#now = now;
		this.#graph = new PluginGraph(now.modules);
		this.#mentions = new RegExp(`\\b(?:${[...this.#graph.words].join("|")})\\b`, "g");
		const saved = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
		if (saved.format === format && now.studio) ({ passes: this.#passes, texts: this.#texts } = saved);
	}

	/** Why `name` has to run, or undefined while its last pass holds. */
	why(name) {
		const pass = this.#passes[name];
		if (!pass) return "hasn't passed here";
		if (pass.studio !== this.#now.studio) return "another Studio version";
		for (const [what, before] of Object.entries(pass.shared)) if (this.#now.shared.get(what) !== before) return `${what} changed`;
		for (const [file, before] of Object.entries(pass.modules)) if (hash(this.#now.modules.get(file) ?? "") !== before) return `src/plugin/${file} changed`;
		for (const [path, before] of Object.entries(pass.data)) if (this.#dataHash(path, pass.tools) !== before) return `${path} changed`;
		for (const [file, { text, all, ...cut }] of Object.entries(pass.js)) {
			const after = this.#now.js.get(file);
			if (after === undefined) return `${file} is gone`;
			if (hash(plain(after)) === text) continue;
			const [old, current] = [parseOnce(this.#texts[text]), parseOnce(after)];
			if (all || !holds(old, current, cut)) return `${file} changed`;
		}
		return undefined;
	}

	/** The phases with only what has to run, and { check name: why }. */
	choose(phases) {
		const why = new Map(phases.flatMap((phase) => phase.checks).map(({ name }) => [name, this.why(name)]).filter(([, reason]) => reason));
		const isNew = Object.values(this.#passes).every(({ plugin }) => plugin !== this.#pluginHash());
		// Every module is loaded with the plugin, so one that no check uses can still keep it from starting, in the game's VM too.
		if (isNew && ![...why.keys()].some((name) => this.#passes[name]?.inTest)) {
			const loads = phases.flatMap((phase) => phase.checks).find(({ name }) => this.#passes[name]?.inTest);
			if (loads) why.set(loads.name, "the plugin changed, and something has to load it");
		}
		return { why, phases: phases.map((phase) => ({ ...phase, checks: phase.checks.filter(({ name }) => why.has(name)) })).filter(({ checks }) => checks.length > 0) };
	}

	#pluginHash() {
		return hash([...this.#now.modules].flat().join("\n"));
	}

	/** A tool's definition only matters to who called it. */
	#dataHash(path, tools) {
		const text = this.#now.data.get(path) ?? "";
		if (basename(path) !== "plugin-tools.json") return hash(text);
		return hash(JSON.stringify(JSON.parse(text || "[]").filter(({ name }) => tools.includes(name))));
	}

	/** Watches from here on. Before any server is started. */
	async watch(checks) {
		this.#cover = await Cover.open();
		for (const { name } of checks) delete this.#passes[name];
		this.#save();
		await this.#take();
	}

	/** Takes what the wiretap hands a Trace: every message there is. */
	add(_who, way, data = "", isBinary = false) {
		if (way === "->" ? data.length < 2_000 : way === "<-" && !isBinary) this.#heard.push([way, data]);
	}

	async #take() {
		const { counted, lost } = await this.#cover.take();
		const use = new Use();
		const dist = slashed(this.#now.dist).toLowerCase();
		const fileOf = (url) => {
			const path = slashed(fileURLToPath(url));
			if (path.toLowerCase().startsWith(`${dist}/`)) return SERVER + path.slice(dist.length + 1);
			return CHECKS + slashed(relative(SCRIPTS, path));
		};
		use.ran = this.#known.learn(this.#now, counted, fileOf);
		for (const url of lost) use.lost.add(url === true ? true : fileOf(url));
		for (const [way, data] of this.#heard.splice(0)) {
			const text = data.toString();
			if (way === "->") use.inTest ||= text.includes('"role":"server"');
			else for (const [word] of text.matchAll(this.#mentions)) use.words.add(word);
		}
		return use;
	}

	/** Once the fixture answers: every check needs what led there. */
	async connected() {
		this.#always = await this.#take();
	}

	/** Once a phase's playtest runs, which all its checks need. */
	async prepared() {
		this.#phase = Use.of(this.#before, await this.#take());
	}

	/** Right before a check runs, or a phase's playtest starts. What this process did since the last one was only bookkeeping. */
	async begin(check) {
		this.#before = await this.#take();
		for (const each of this.#before.ran) if (each.startsWith(CHECKS)) this.#before.ran.delete(each);
		this.#current = check?.name;
		this.#borrowed = new Set();
	}

	/** The same object, but whoever reads what another check put there needs what that one used. */
	share(object) {
		const writers = new Map();
		return new Proxy(object, {
			set: (target, key, value) => {
				writers.set(key, this.#current);
				return Reflect.set(target, key, value);
			},
			get: (target, key) => {
				const writer = writers.get(key);
				if (writer && writer !== this.#current && (!Array.isArray(target) || /^\d+$/.test(String(key)))) this.#borrowed.add(writer);
				return Reflect.get(target, key);
			},
		});
	}

	/** Right after a check, however it went. Only a pass is remembered. */
	async end(check, passed) {
		const use = Use.of(this.#before, await this.#take(), ...[...this.#borrowed].map((name) => this.#uses.get(name)).filter(Boolean));
		this.#uses.set(check.name, use);
		this.#current = undefined;
		// Studio may have updated itself as it opened.
		if (!passed || !this.#now.studio || this.#now.findStudio() !== this.#now.studio) return;
		this.#passes[check.name] = this.#remember(check, use);
		this.#save();
	}

	/** Drops every pass of this run: any of its checks may be the one that left something behind. */
	forget() {
		for (const name of this.#uses.keys()) delete this.#passes[name];
		this.#save();
	}

	#remember(check, own) {
		const use = Use.of(this.#always, this.#phase, own);
		const { ran, words, lost, inTest } = use;
		// Studio's own behaviour doesn't change with Tart, only with what the check asks.
		const isOurs = (file) => !check.asksStudio || file.startsWith(CHECKS);
		const files = new Map(this.#known.files().filter(isOurs).map((file) => [file, parseOnce(this.#now.js.get(file))]));
		const functions = this.#known.functions(check.asksStudio ? own.ran : ran);
		for (const file of functions.keys()) if (!files.has(file)) functions.delete(file);

		const entries = new Map([...files].filter(([file]) => file.startsWith(CHECKS)).flatMap(([file, each]) => {
			const at = entryOf(each, check.name);
			return at ? [[file, [at]]] : [];
		}));
		const cuts = slice(files, functions, entries);
		const js = {};
		let said = "";
		for (const [file, { lines }] of files) {
			const cut = cuts.get(file) ?? { pieces: [], imports: [] };
			// Where it isn't written down under its name, any of the checks' files may hold it.
			const all = (file.startsWith(SERVER) && (lost.has(true) || lost.has(file))) || (entries.size === 0 && file.startsWith(CHECKS) && cut.pieces.length > 0);
			const text = plain(this.#now.js.get(file));
			if (!all && cut.pieces.length === 0 && !effects(files.get(file))) continue;
			js[file] = { text: hash(text), all, ...cut };
			this.#texts[hash(text)] = text;
			if (file.startsWith(CHECKS)) for (const [from, to] of cut.pieces.flat()) said += `${lines.slice(from, to + 1).join("\n")}\n`;
		}
		const tools = this.#graph.tools.filter((tool) => words.has(tool));
		const modules = [...(check.asksStudio ? [] : this.#graph.used(words)), ...this.#graph.named(said)];
		const data = [...dataFiles(this.#now, said), ...(check.asksStudio ? [] : ["server/plugin-tools.json"])];
		return {
			studio: this.#now.studio,
			shared: Object.fromEntries([...this.#now.shared].filter(([what]) => !check.asksStudio || what === "the fixture")),
			modules: Object.fromEntries(modules.map((file) => [file, hash(this.#now.modules.get(file))])),
			data: Object.fromEntries(data.map((path) => [path, this.#dataHash(path, tools)])),
			tools,
			js,
			plugin: this.#pluginHash(),
			inTest,
		};
	}

	#save() {
		const used = new Set(Object.values(this.#passes).flatMap(({ js }) => Object.values(js).map(({ text }) => text)));
		this.#texts = Object.fromEntries(Object.entries(this.#texts).filter(([key]) => used.has(key)));
		mkdirSync(dirname(this.#file), { recursive: true });
		const whole = `${this.#file}.new`;
		writeFileSync(whole, JSON.stringify({ format, passes: this.#passes, texts: this.#texts }));
		renameSync(whole, this.#file);
	}

	close() {
		this.#cover?.close();
	}
}
