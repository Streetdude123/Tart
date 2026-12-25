// Which checks still hold since they last passed, so a run can leave them out. The whole server counts for every check, and so
// do the live checks' own files, but for what other checks run. Only the plugin is told apart, by the tools a check called.
//
// A change is met with more checks rather than fewer. What nothing here can see is a change of Studio's own without a new
// version, and what an earlier check left behind other than by `run` or the list of stops; --full asks everything again.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { robloxFolder } from "../../dist/config.js";
import { fileURLToPath, pathToFileURL } from "node:url";
import { REPO, rewireEntry } from "./build.mjs";
import { phases } from "./checks.mjs";
import { PluginGraph, readPlugin } from "./plugin-graph.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..");
const PLUGIN = "src/plugin/";
const TOOLS = "server/plugin-tools.json";
const FIXTURE = "the fixture";

const hash = (text) => createHash("sha256").update(text).digest("hex").slice(0, 20);
const plain = (text) => text.replaceAll("\r\n", "\n");
const read = (path) => plain(readFileSync(path, "utf8"));
const withoutComments = (text) => text.replace(/^\s*(?:\/\/.*|\/\*\*.*\*\/)?\n/gm, "");
const filesIn = (root, isWanted) => readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile() && isWanted(entry.name)).map((entry) => join(entry.parentPath, entry.name)).sort();
const slashed = (path) => path.replaceAll("\\", "/");
const inRepo = (path) => slashed(relative(REPO, path));

/** What tells what a check used. Once it tells it another way, no pass from before counts. */
const format = hash(["passes.mjs", "plugin-graph.mjs"].map((name) => read(join(HERE, name))).join("\n"));

const isCheck = (value) => typeof value?.name === "string" && typeof value.run === "function";
const checkNames = new Set(phases.flatMap((phase) => phase.checks).map(({ name }) => name));

/** Every file the checks and the bridge load: { text, checks: the names it is only there for, or undefined if it's there for all }. */
async function loadScripts() {
	const scripts = new Map();
	const importers = new Map();
	const queue = ["checks.mjs", "bridge.mjs"].map((name) => join(HERE, name));
	for (const path of queue) {
		const text = read(path);
		const exported = Object.values(await import(pathToFileURL(path).href)).flat();
		scripts.set(path, { text, checks: exported.every(isCheck) ? exported.map(({ name }) => name) : undefined });
		for (const [, from] of text.matchAll(/^(?:import|export) [^;]*? from "(\..+?)";/gm)) {
			const target = join(dirname(path), from);
			importers.set(target, (importers.get(target) ?? 0) + 1);
			if (!queue.includes(target)) queue.push(target);
		}
	}
	// One that something else uses too, or that is wrapped in a check of another name, is more than its own checks.
	for (const [path, script] of scripts) if (importers.get(path) !== 1 || !script.checks?.every((name) => checkNames.has(name))) script.checks = undefined;
	return new Map([...scripts].map(([path, script]) => [inRepo(path), script]));
}

// As they are loaded: a run takes minutes, and they may be edited meanwhile.
const loadedScripts = await loadScripts();
const loadedRuns = phases.flatMap((phase) => phase.checks).map(({ name, run }) => [name, plain(run.toString())]);

/** Which Studio would open, without opening it. Undefined where this can't tell, and then nothing is remembered. */
export function installedStudio(folder = process.platform === "win32" ? robloxFolder("Versions") : undefined) {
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

const joined = (root, files, change = (text) => text) => files.map((path) => `${slashed(relative(root, path))}\n${change(read(path))}`).join("\n");

/** Everything a check can use, as it is now. */
export function readNow({ dist = join(REPO, "server", "dist"), plugin = join(REPO, "src", "plugin"), findStudio = installedStudio } = {}) {
	const modules = readPlugin(plugin);
	modules.set("init.server.luau", rewireEntry(modules.get("init.server.luau"), "this", ""));
	const asked = [...filesIn(join(HERE, "probes"), (name) => name.endsWith(".luau")), ...filesIn(SCRIPTS, (name) => /^check-.*\.luau$/.test(name)), join(REPO, "tests", "studio-facts.json"), join(REPO, TOOLS)];
	return {
		studio: findStudio(),
		findStudio,
		scripts: loadedScripts,
		/** [name, source] of what each check runs. */
		runs: loadedRuns,
		modules,
		data: new Map([...new Set(asked)].map((path) => [inRepo(path), read(path)])),
		shared: new Map([
			[FIXTURE, joined(HERE, filesIn(join(HERE, "fixture"), () => true))],
			["the server", joined(dist, filesIn(dist, (name) => name.endsWith(".js") && !/\.test(ing)?\.js$/.test(name)), withoutComments)],
			["the server's dependencies", dependencies()],
		]),
	};
}

/** What was seen of some stretch of a run: the names said to the plugin, the checks that made what it read, and whether it had a playtest. */
class Use {
	words = new Set();
	names = new Set();
	inTest = false;

	add(...uses) {
		for (const { words, names, inTest } of uses) {
			for (const word of words) this.words.add(word);
			for (const name of names) this.names.add(name);
			this.inTest ||= inTest;
		}
		return this;
	}
}

/** `now`, and what is worked out from it once for all windows. */
class Known {
	#runsIn = new Map();
	#stripped = new Map();
	#hashes = new Map();

	constructor(now) {
		this.now = now;
		this.graph = new PluginGraph(now.modules);
		this.mentions = new RegExp(`\\b(?:${[...this.graph.words].join("|")})\\b`, "g");
		this.plugin = hash([...now.modules].flat().join("\n"));
	}

	/** A file of the live checks without what only other checks run. */
	scriptFor(file, names) {
		const { text } = this.now.scripts.get(file);
		if (!this.#runsIn.has(file)) this.#runsIn.set(file, this.now.runs.filter(([, source]) => text.includes(source)).sort(([, a], [, b]) => b.length - a.length));
		const own = this.now.runs.filter(([name]) => names.includes(name)).map(([, source]) => source);
		const others = this.#runsIn.get(file).filter(([, source]) => !own.some((each) => each.includes(source)));
		const key = [file, ...others.map(([name]) => name)].join("\n");
		if (!this.#stripped.has(key)) this.#stripped.set(key, withoutComments(others.reduce((left, [, source]) => left.replaceAll(source, ""), text)));
		return this.#stripped.get(key);
	}

	/** What `what` is now, to a check that called `tools` and used what the checks in `names` run. */
	hashOf(what, { tools, names }) {
		const { shared, scripts, modules, data } = this.now;
		// A tool's definition only matters to who called it.
		const text = scripts.has(what) ? this.scriptFor(what, names)
			: what === TOOLS ? JSON.stringify(JSON.parse(data.get(what)).filter(({ name }) => tools.includes(name)))
			: shared.get(what) ?? data.get(what) ?? modules.get(what.slice(PLUGIN.length)) ?? "";
		if (!this.#hashes.has(text)) this.#hashes.set(text, hash(text));
		return this.#hashes.get(text);
	}
}

export class Passes {
	#file;
	#known;
	#passes;
	#heard = new Use();
	#always = new Use();
	#phase = new Use();
	#uses = new Map();
	#current;

	/** `file` belongs to one worktree; what is in it is compared with `now` by content, so another build's pass never fits. */
	constructor(file, now = readNow(), shared = undefined) {
		this.#file = file;
		this.#known = shared?.known ?? new Known(now);
		const saved = shared || !existsSync(file) ? {} : JSON.parse(readFileSync(file, "utf8"));
		this.#passes = shared?.passes ?? (saved.format === format && now.studio ? saved.passes : {});
	}

	/** The same passes, for another window of the run: what is heard in one says nothing of a check in the next. */
	inWindow() {
		return new Passes(this.#file, this.#known.now, { known: this.#known, passes: this.#passes });
	}

	/** Why `name` has to run, or undefined while its last pass holds. */
	why(name) {
		const pass = this.#passes[name];
		if (!pass) return "hasn't passed here";
		if (pass.studio !== this.#known.now.studio) return "another Studio version";
		const changed = Object.entries(pass.used).find(([what, before]) => this.#known.hashOf(what, pass) !== before);
		return changed && `${changed[0]} changed`;
	}

	/** The phases with only what has to run, and { check name: why }. */
	choose(phases) {
		const why = new Map(phases.flatMap((phase) => phase.checks).map(({ name }) => [name, this.why(name)]).filter(([, reason]) => reason));
		const isNew = Object.values(this.#passes).every(({ plugin }) => plugin !== this.#known.plugin);
		// Every module is loaded with the plugin, so one that no check uses can still keep it from starting, in the game's VM too.
		if (isNew && ![...why.keys()].some((name) => this.#passes[name]?.inTest)) {
			const loads = phases.flatMap((phase) => phase.checks).find(({ name }) => this.#passes[name]?.inTest);
			if (loads) why.set(loads.name, "the plugin changed, and something has to load it");
		}
		return { why, phases: phases.map((phase) => ({ ...phase, checks: phase.checks.filter(({ name }) => why.has(name)) })).filter(({ checks }) => checks.length > 0) };
	}

	/** Before any server is started. What is about to run has no pass until it passes again, so an interrupted run leaves none. */
	watch(checks) {
		for (const { name } of checks) delete this.#passes[name];
		this.#save();
	}

	/** Takes what the wiretap hands a Trace: every message there is. */
	add(_who, way, data = "", isBinary = false) {
		if (way === "->" && data.length < 2_000) this.#heard.inTest ||= data.toString().includes('"role":"server"');
		if (way === "<-" && !isBinary) for (const [word] of data.toString().matchAll(this.#known.mentions)) this.#heard.words.add(word);
	}

	#take() {
		const heard = this.#heard;
		this.#heard = new Use();
		return heard;
	}

	/** Once the fixture answers: every check needs what led there. */
	connected() {
		this.#always = this.#take();
	}

	/** Once a phase's playtest runs, which all its checks need. */
	prepared() {
		this.#phase = this.#take();
	}

	begin(check) {
		this.#current = check.name;
		this.#heard.names.add(check.name);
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
				const writer = this.#uses.get(writers.get(key));
				if (writer && (!Array.isArray(target) || /^\d+$/.test(String(key)))) this.#heard.add(writer);
				return Reflect.get(target, key);
			},
		});
	}

	/** Right after a check, however it went. Only a pass is remembered. */
	end(check, passed) {
		const use = this.#take();
		this.#uses.set(check.name, use);
		this.#current = undefined;
		// Studio may have updated itself as it opened.
		const { studio, findStudio } = this.#known.now;
		if (!passed || !studio || findStudio() !== studio) return;
		this.#passes[check.name] = this.#remember(check, new Use().add(this.#always, this.#phase, use));
		this.#save();
	}

	/** Drops every pass this window gave: any of its checks may be the one that left something behind. */
	forget() {
		for (const name of this.#uses.keys()) delete this.#passes[name];
		this.#save();
	}

	#remember({ asksStudio }, { words, names: borrowed, inTest }) {
		const { now, graph, plugin } = this.#known;
		const names = [...borrowed];
		const scripts = [...now.scripts].filter(([, { checks }]) => !checks || checks.some((name) => borrowed.has(name))).map(([file]) => file);
		const said = scripts.map((file) => this.#known.scriptFor(file, names)).join("\n");
		const modules = graph.named(said);
		const used = [FIXTURE, ...scripts, ...this.#dataIn(said)];
		// Studio's own behaviour doesn't change with Tart, only with what the check asks.
		if (!asksStudio) {
			used.push(...now.shared.keys(), TOOLS);
			modules.push(...graph.used(words));
		}
		used.push(...modules.map((file) => PLUGIN + file));
		const asked = { tools: graph.tools.filter((tool) => words.has(tool)), names };
		return { studio: now.studio, ...asked, used: Object.fromEntries(used.map((what) => [what, this.#known.hashOf(what, asked)])), plugin, inTest };
	}

	/** Data files that code reads: it says their name, and a probe's or a check script's also without what is around it. */
	#dataIn(code) {
		return [...this.#known.now.data.keys()].filter((path) => {
			const name = basename(path);
			const short = name.replace(/\.luau$/, "").replace(/^check-/, "");
			return path !== TOOLS && (code.includes(name) || (name.endsWith(".luau") && [`"${short}"`, `'${short}'`, `\`${short}\``].some((quoted) => code.includes(quoted))));
		});
	}

	#save() {
		mkdirSync(dirname(this.#file), { recursive: true });
		const whole = `${this.#file}.new`;
		writeFileSync(whole, JSON.stringify({ format, passes: this.#passes }));
		renameSync(whole, this.#file);
	}
}
