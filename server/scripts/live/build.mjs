// Everything a live run needs, built into .local/live: the fixture place, and for each repo its server and a
// plugin that only wakes up in the fixture, so neither the person's own Tart nor their open places are involved.

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO = join(HERE, "..", "..", "..");
// Inside the repo and ignored by git, so a server copied here still finds this repo's node_modules.
export const OUT = join(REPO, ".local", "live");
export const FIXTURE = "TartLiveFixture";
/** The whole name of a window that may be touched, with what Studio adds for a saved file. */
export const IS_FIXTURE = new RegExp(`^${FIXTURE}(Bench|\\d)?(\\.rbxlx?)?$`);
/** A fourth would save nothing: a run is never shorter than its longest phase. */
export const MOST_WINDOWS = 3;
const WINDOWS = Array.from({ length: MOST_WINDOWS }, (_, index) => index + 1);
/** The number of the server that opens windows by itself, for the checks of tart.open. None of a run's own windows has it. */
export const OPENS = MOST_WINDOWS + 1;
/** Another one, for the check that opens a window while a test starts: it can run at the same time as the others. */
export const OPENS_BESIDE = OPENS + 1;
/** A place of its own for each window of a run, as Studio locks one it has open and names what it saves after it. */
export const fixtureFile = (window = 1) => join(OUT, `${FIXTURE}${window === 1 ? "" : window}.rbxl`);
/** The window of the agent benchmark, which has the first one's servers. */
export const BENCH = "Bench";
/** The same with LibMP in it, for the agent benchmark: both products profile better with it, and neither may have to fetch it. */
export const BENCH_FILE = fixtureFile(BENCH);
const LIBMP = join(REPO, ".claude", "skills", "tart-optimization", "LibMP.luau");
/** A wally Packages folder with the real React, for the check that mounts its stories. Not in git. */
const REACT = join(REPO, ".local", "React");
export const ORIGINAL = join(homedir(), "Gizmo");
/** On the place while the build to compare with has a server to reach. Its plugin stays out of playtests otherwise. */
export const COMPARING = "TartLiveComparing";
const PORTS = { this: 8801, original: 8802 };
const PORTS_APART = 10;
/** Every window loads the same plugin file, so the place says which servers are its own. */
const portAttribute = (label) => `TartLivePort_${label}`;
const portOf = (label, window) => PORTS[label] + (window === BENCH ? 0 : window - 1) * PORTS_APART;
/** What a server notes there is about its window alone. */
export const homeOf = (label, window = 1) => join(OUT, label, window > 1 ? `home${window}` : "home");

// A plugin still dialling as its test ends leaves the connection behind, and after three or four no HTTP request of this Studio finishes.
const WAKE_ONLY_COMPARED = `
if not game:GetService("RunService"):IsEdit() and not workspace:GetAttribute("${COMPARING}") then return end`;

/** Put before a plugin's entry script: it stops that in any other place, and stands in for its `plugin`. */
const preamble = (label, token) => `-- Added by server/scripts/live/build.mjs.
do
	local RunService = game:GetService("RunService")
	if not RunService:IsEdit() and RunService:GetAttribute("LivePluginAt") == nil then
		RunService:SetAttribute("LivePluginAt", os.clock())
	end
	local function isFixture(): boolean
		-- The name is there before the place is.
		if RunService:IsEdit() then return workspace:GetAttribute("${portAttribute(label)}") ~= nil end
		return string.find(game.Name, "^${FIXTURE}") ~= nil or workspace:GetAttribute("${FIXTURE}") == true
	end
	local deadline = os.clock() + 20
	while not isFixture() do
		if os.clock() > deadline then return end
		task.wait()
	end
end
${label === "original" ? WAKE_ONLY_COMPARED : ""}
local plugin: any = (function(studio: any): any
	local standIn = {}
	function standIn:GetSetting(key: string): any
		if key == "port" then return string.format("%d", workspace:GetAttribute("${portAttribute(label)}")) end
		if key == "token" then return "${token}" end
		-- Every local plugin of every window saves in one file, so nothing is written there that a run doesn't need.
		if key == "placeGuid" then return "${FIXTURE}" end
		return studio:GetSetting("live_" .. key)
	end
	function standIn:SetSetting(key: string, value: any)
		studio:SetSetting("live_" .. key, value)
	end
	return setmetatable(standIn, {
		__index = function(_, key: string): any
			local value = studio[key]
			if type(value) ~= "function" then return value end
			return function(_, ...) return value(studio, ...) end
		end,
	})
end)(plugin)

-- So probes/cancel.luau can send a call and cancel it as the server does. Once the bridge is set up.
task.defer(function()
	local dispatch = script.Bridge:FindFirstChild("Dispatch")
	if dispatch then
		require(script.Env).state.live = { Dispatch = (require :: any)(dispatch) }
	end
end)
`;

/** The plugin's entry script, tied to the fixture and to the servers its place names. */
export const rewireEntry = (source, label, token) => preamble(label, token) + source;

/** Names what two copies of Tart in one Studio would share, or each would destroy the other's way into the game's VM and take its hooks in _G. */
export function renameShared(plugin, label, product = "Tart") {
	const mine = `__TARTLIVE_${label}_`;
	for (const entry of readdirSync(plugin, { recursive: true, withFileTypes: true })) {
		if (!entry.name.endsWith(".luau")) continue;
		const path = join(entry.parentPath ?? entry.path, entry.name);
		const source = readFileSync(path, "utf8");
		const own = source.replaceAll(`__${product.toUpperCase()}_`, mine).replace(new RegExp(`"${product}(_Panel|Player|ViewLend|ViewTake)"`, "g"), `"TartLive_${label}_$1"`);
		if (own !== source) writeFileSync(path, own);
	}
}

/** The agent benchmark restarts a bridge before each of its runs, and what Gizmo's plugin says of that would be in the output that the others' agents read. */
function hushRestarts(plugin) {
	const path = join(plugin, "Bridge", "init.luau");
	const source = readFileSync(path, "utf8");
	const quiet = source.replace("warn(`[Gizmo] socket error {status}: {reason}`)", "");
	if (quiet === source) throw new Error("Gizmo's plugin no longer warns the way it did, so there's nothing to hush");
	writeFileSync(path, quiet);
}

/** Tart was split off from Gizmo, so an older repo to compare with goes by that name. */
function productOf(repo) {
	return readFileSync(join(repo, "package.json"), "utf8").includes("/gizmo\"") ? "Gizmo" : "Tart";
}

export function pluginFile(label) {
	return join(OUT, "plugins", `TartLive-${label}.rbxmx`);
}

/** Compiles a repo's server into `dist`, and gives that back. */
export function compileServer(repo, dist) {
	rmSync(dist, { recursive: true, force: true });
	// A git worktree has its node_modules in the checkout it came from.
	const tsc = join(dirname(createRequire(import.meta.url).resolve("typescript/package.json")), "bin", "tsc");
	execFileSync(process.execPath, [tsc, "-p", join(repo, "server", "tsconfig.json"), "--outDir", dist], { stdio: "inherit" });
	return dist;
}

function buildRepo(label, repo) {
	const dir = join(OUT, label);
	const server = join(dir, "server");
	rmSync(server, { recursive: true, force: true });
	rmSync(join(dir, "plugin"), { recursive: true, force: true });

	compileServer(repo, join(server, "dist"));
	for (const name of ["package.json", "plugin-tools.json"]) {
		if (existsSync(join(repo, "server", name))) cpSync(join(repo, "server", name), join(server, name));
	}

	const tokenPath = join(homeOf(label), "token");
	const token = existsSync(tokenPath) ? readFileSync(tokenPath, "utf8").trim() : randomBytes(32).toString("hex");
	for (const window of [...WINDOWS, OPENS, OPENS_BESIDE]) {
		mkdirSync(homeOf(label, window), { recursive: true });
		writeFileSync(join(homeOf(label, window), "token"), token);
	}
	const rojo = join("src", "rojo");
	if (existsSync(join(repo, rojo))) cpSync(join(repo, rojo), join(dir, rojo), { recursive: true });
	const entry = join(dir, "plugin", "init.server.luau");
	cpSync(join(repo, "src", "plugin"), join(dir, "plugin"), { recursive: true });
	writeFileSync(entry, rewireEntry(readFileSync(entry, "utf8").replaceAll("\r\n", "\n"), label, token));
	const product = productOf(repo);
	writeFileSync(join(dir, "product"), product);
	renameShared(join(dir, "plugin"), label, product);
	if (product === "Gizmo") hushRestarts(join(dir, "plugin"));
	const project = join(dir, "plugin.project.json");
	writeFileSync(project, JSON.stringify({ name: `TartLive-${label}`, tree: { $path: "plugin" } }));
	execFileSync("rojo", ["build", project, "-o", pluginFile(label)], { stdio: "ignore" });

	const git = (...args) => execFileSync("git", ["--no-optional-locks", "-C", repo, ...args], { encoding: "utf8" }).trim();
	const edited = git("status", "--porcelain") ? " with uncommitted edits" : "";
	writeFileSync(join(dir, "built-from"), `${git("log", "-1", "--format=%h %s")}${edited}`);
}

/** A small place for tart.open to build, whose windows reach the server of that number. */
export const projectFor = (name, window, version) => ({
	name,
	tree: { $className: "DataModel", Workspace: { $properties: { Attributes: { [FIXTURE]: { Bool: true }, [portAttribute("this")]: { Float64: portOf("this", window) }, Version: { String: version } } } } },
});

function buildPlace(file, window, change = () => {}) {
	const fixture = join(HERE, "fixture");
	const withFullPaths = (node) => Object.fromEntries(Object.entries(node).map(([name, value]) => [name, name === "$path" ? join(fixture, value) : value?.constructor === Object ? withFullPaths(value) : value]));
	const { tree } = withFullPaths(JSON.parse(readFileSync(join(fixture, "default.project.json"), "utf8")));
	for (const label of Object.keys(PORTS)) tree.Workspace.$properties.Attributes[portAttribute(label)] = { Float64: portOf(label, window) };
	change(tree);
	const name = basename(file, ".rbxl");
	const project = join(OUT, `${name}.project.json`);
	writeFileSync(project, JSON.stringify({ name, tree }));
	execFileSync("rojo", ["build", project, "-o", file], { stdio: "ignore" });
}

export const PLUGINS = ["this", "original", "person"];
const hasPlugin = (repo) => existsSync(join(repo, "src", "plugin"));

function buildPlugin(label, original) {
	if (label === "person") execFileSync("rojo", ["build", join(HERE, "person", "default.project.json"), "-o", pluginFile("person")], { stdio: "ignore" });
	else buildRepo(label, label === "this" ? REPO : original);
}

/** The place and the plugins for these labels, or everything, the benchmark's place too, without the original where there's none. */
export function prepare(original, labels) {
	mkdirSync(join(OUT, "plugins"), { recursive: true });
	for (const window of WINDOWS) buildPlace(fixtureFile(window), window, (tree) => existsSync(REACT) && (tree.ServerStorage = { React: { $path: REACT } }));
	if (!labels) buildPlace(BENCH_FILE, 1, (tree) => (tree.ReplicatedStorage.LibMP = { $path: LIBMP }));
	else if (labels.includes("original") && !hasPlugin(original)) throw new Error(`there's no repo to compare with in ${original}; name one with --original`);
	const wanted = labels ?? PLUGINS.filter((label) => label !== "original" || hasPlugin(original));
	for (const label of wanted) buildPlugin(label, original);
	return wanted.map(pluginFile);
}

/** How to reach a build in one of a run's windows, or undefined before `prepare` made one. */
export function preparedBuild(label, window = 1) {
	const dir = join(OUT, label);
	if (!existsSync(join(dir, "built-from"))) return undefined;
	return {
		label,
		product: readFileSync(join(dir, "product"), "utf8"),
		port: portOf(label, window),
		home: homeOf(label, window),
		dist: join(dir, "server", "dist"),
		plugin: join(dir, "plugin"),
		builtFrom: readFileSync(join(dir, "built-from"), "utf8"),
	};
}
