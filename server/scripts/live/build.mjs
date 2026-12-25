// Everything a live run needs, built into .local/live: the fixture place, and for each repo its server and a
// plugin that only wakes up in the fixture, so neither the person's own Tart nor their open places are involved.

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO = join(HERE, "..", "..", "..");
// Inside the repo and ignored by git, so a server copied here still finds this repo's node_modules.
export const OUT = join(REPO, ".local", "live");
export const FIXTURE = "TartLiveFixture";
/** The whole name of a window that may be touched, with what Studio adds for a saved file. */
export const IS_FIXTURE = new RegExp(`^${FIXTURE}(Bench)?(\\.rbxlx?)?$`);
export const FIXTURE_FILE = join(OUT, `${FIXTURE}.rbxl`);
/** The same with LibMP in it, for the agent benchmark: both products profile better with it, and neither may have to fetch it. */
export const BENCH_FILE = join(OUT, `${FIXTURE}Bench.rbxl`);
const LIBMP = join(REPO, ".claude", "skills", "tart-optimization", "LibMP.luau");
export const ORIGINAL = join(homedir(), "Gizmo");
/** On the place while the build to compare with has a server to reach. Its plugin stays out of playtests otherwise. */
export const COMPARING = "TartLiveComparing";
const PORTS = { this: 8801, original: 8802 };

const WAKE_ONLY_IN_FIXTURE = `
-- Added by server/scripts/live/build.mjs: marks when the plugin ran, and stops here in any other place.
do
	local RunService = game:GetService("RunService")
	if not RunService:IsEdit() and RunService:GetAttribute("LivePluginAt") == nil then
		RunService:SetAttribute("LivePluginAt", os.clock())
	end
	local function isFixture(): boolean
		return string.find(game.Name, "^${FIXTURE}") ~= nil or workspace:GetAttribute("${FIXTURE}") == true
	end
	local deadline = os.clock() + 20
	while not isFixture() do
		if os.clock() > deadline then return end
		task.wait()
	end
end
`;

// A test that ends while a plugin is still dialling leaves that connection behind, and after three or four of them no HTTP
// request of this Studio finishes: no character spawns in any later playtest.
const WAKE_ONLY_COMPARED = `
if not game:GetService("RunService"):IsEdit() and not workspace:GetAttribute("${COMPARING}") then return end
`;

const INIT = "Bridge.Init(script.Tools, { GetPlaceGuid = getPlaceGuid })\n";
// So probes/cancel.luau can send a call and cancel it as the server does, and read what became of it.
const SHOW_DISPATCH = `do
	local dispatch = script.Bridge:FindFirstChild("Dispatch")
	if dispatch then
		require(script.Env).state.live = { Dispatch = (require :: any)(dispatch) }
	end
end
`;

/** The plugin's entry script, tied to one server and to the fixture. Throws if the script no longer has the parts it replaces. */
export function rewireEntry(source, port, token, onlyCompared = false) {
	const replace = (text, from, to) => {
		if (!text.includes(from)) throw new Error(`src/plugin/init.server.luau no longer contains ${from}; update rewireEntry in build.mjs`);
		return text.replaceAll(from, to);
	};
	let entry = replace(source, "--!strict\n", `--!strict\n${WAKE_ONLY_IN_FIXTURE}${onlyCompared ? WAKE_ONLY_COMPARED : ""}`);
	entry = replace(entry, INIT, INIT + SHOW_DISPATCH);
	entry = replace(entry, 'plugin:GetSetting("port")', `"${port}"`);
	entry = replace(entry, 'plugin:GetSetting("token")', `"${token}"`);
	// The rest are its own keys, in case Studio files settings for both copies together.
	return entry.replaceAll('plugin:GetSetting("', 'plugin:GetSetting("live_').replaceAll('plugin:SetSetting("', 'plugin:SetSetting("live_');
}

/**
 * Names the copies of Tart in one Studio would share: each would destroy the other's way into the game's VM, and take
 * the other's hooks in _G for its own. A client's number is an attribute in CoreGui, given by each one's own server.
 */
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
	mkdirSync(join(dir, "home"), { recursive: true });

	compileServer(repo, join(server, "dist"));
	for (const name of ["package.json", "plugin-tools.json"]) {
		if (existsSync(join(repo, "server", name))) cpSync(join(repo, "server", name), join(server, name));
	}

	const tokenPath = join(dir, "home", "token");
	if (!existsSync(tokenPath)) writeFileSync(tokenPath, randomBytes(32).toString("hex"));
	const token = readFileSync(tokenPath, "utf8").trim();
	const entry = join(dir, "plugin", "init.server.luau");
	cpSync(join(repo, "src", "plugin"), join(dir, "plugin"), { recursive: true });
	writeFileSync(entry, rewireEntry(readFileSync(entry, "utf8").replaceAll("\r\n", "\n"), PORTS[label], token, label === "original"));
	const product = productOf(repo);
	writeFileSync(join(dir, "product"), product);
	renameShared(join(dir, "plugin"), label, product);
	const project = join(dir, "plugin.project.json");
	writeFileSync(project, JSON.stringify({ name: `TartLive-${label}`, tree: { $path: "plugin" } }));
	mkdirSync(join(OUT, "plugins"), { recursive: true });
	execFileSync("rojo", ["build", project, "-o", pluginFile(label)], { stdio: "ignore" });

	const git = (...args) => execFileSync("git", ["--no-optional-locks", "-C", repo, ...args], { encoding: "utf8" }).trim();
	const edited = git("status", "--porcelain") ? " with uncommitted edits" : "";
	writeFileSync(join(dir, "built-from"), `${git("log", "-1", "--format=%h %s")}${edited}`);
}

function buildBenchPlace() {
	const fixture = join(HERE, "fixture");
	const withFullPaths = (node) => Object.fromEntries(Object.entries(node).map(([name, value]) => [name, name === "$path" ? join(fixture, value) : value?.constructor === Object ? withFullPaths(value) : value]));
	const { tree } = withFullPaths(JSON.parse(readFileSync(join(fixture, "default.project.json"), "utf8")));
	tree.ReplicatedStorage.LibMP = { $path: LIBMP };
	const project = join(OUT, "bench.project.json");
	writeFileSync(project, JSON.stringify({ name: `${FIXTURE}Bench`, tree }));
	execFileSync("rojo", ["build", project, "-o", BENCH_FILE], { stdio: "ignore" });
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
	execFileSync("rojo", ["build", join(HERE, "fixture", "default.project.json"), "-o", FIXTURE_FILE], { stdio: "ignore" });
	if (!labels) buildBenchPlace();
	else if (labels.includes("original") && !hasPlugin(original)) throw new Error(`there's no repo to compare with in ${original}; name one with --original`);
	const wanted = labels ?? PLUGINS.filter((label) => label !== "original" || hasPlugin(original));
	for (const label of wanted) buildPlugin(label, original);
	return wanted.map(pluginFile);
}

/** How to reach a build, or undefined before `prepare` made one. */
export function preparedBuild(label) {
	const dir = join(OUT, label);
	if (!existsSync(join(dir, "built-from"))) return undefined;
	return {
		label,
		product: readFileSync(join(dir, "product"), "utf8"),
		port: PORTS[label],
		home: join(dir, "home"),
		dist: join(dir, "server", "dist"),
		plugin: join(dir, "plugin"),
		builtFrom: readFileSync(join(dir, "built-from"), "utf8"),
	};
}
