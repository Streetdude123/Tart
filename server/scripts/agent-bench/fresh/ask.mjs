// Fresh headless Claudes with ordinary file tools and this build of Tart, one per game, all at once.
import { spawn, spawnSync } from "node:child_process";
import { createWriteStream, copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const REPO = join(import.meta.dirname, "..", "..", "..", "..");
const from = (path) => import(pathToFileURL(join(REPO, path)));
const { preparedBuild, pluginFile, OPENS } = await from("server/scripts/live/build.mjs");
const { serverEnv } = await from("server/scripts/live/studio.mjs");
const [root, out, only, model = "claude-sonnet-5-6"] = process.argv.slice(2);

const JOBS = {
	CoinRush: "Players of this game say that picking up one coin sometimes counts several times. See it happen in the running game, fix it in the project's files, and prove in the running game that it's fixed. Tell me how much one coin gave before and after, and look at the counter on the player's screen after a pickup to check that it reads right.",
	SlideDoor: "When a player walks up to the door in this game it slides open, but players say the motion looks wrong. Watch how it really moves on a player's screen, tell me moment by moment what you saw, fix it in the project's files, and watch it again to check.",
	StartMenu: "This game shows a loading screen and then a menu with a Play button. Check in the running game, as a player would, that Play works as soon as it can be clicked, and fix what's wrong in the project's files. I'll have many more tests run on this game, so also set the project up so that they don't begin before the menu can be clicked.",
	JumpPad: "The jump pad in this game should throw a player up onto the ledge. Try 90, 115 and 140 for UP in the running game, tell me for each how high the player got and whether they landed on the ledge, then save the lowest one that works in the project's files.",
};

const build = preparedBuild("this", OPENS);
const dir = join(process.env.TEMP, "tart-trial-mcp");
mkdirSync(dir, { recursive: true });
mkdirSync(out, { recursive: true });
const env = Object.fromEntries(Object.entries(serverEnv(build)).filter(([name]) => name.startsWith("TART_") && name !== "TART_PLUGINS_DIR" && name !== "TART_NO_DAEMON"));
const config = join(dir, "mcp.json");
writeFileSync(config, JSON.stringify({ mcpServers: { tart: { command: process.execPath, args: [join(build.dist, "index.js")], env } } }));
const kept = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(CLAUDE|AI_AGENT$|MCP_|TART_|GIZMO_)/.test(name)));

const plugin = join(process.env.LOCALAPPDATA, "Roblox", "Plugins", "TartLive-this.rbxmx");
const hadPlugin = existsSync(plugin);
copyFileSync(pluginFile("this"), plugin);
try {
	await Promise.all(Object.entries(JOBS).filter(([name]) => !only || only === "all" || only.split(",").includes(name)).map(([name, prompt]) => new Promise((done) => {
		const child = spawn("claude", ["-p", "--model", model, "--effort", "medium", "--max-turns", "60", "--output-format", "stream-json", "--verbose", "--strict-mcp-config", "--mcp-config", config, "--tools", "Read,Edit,Write,Glob,Grep", "--allowedTools", "mcp__tart__execute,Read,Edit,Write,Glob,Grep", "--permission-mode", "dontAsk", "--setting-sources", "", "--disable-slash-commands", "--no-session-persistence", "--no-chrome"], { cwd: join(root, name), env: { ...kept, CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" }, stdio: ["pipe", "pipe", "pipe"] });
		child.stdin.end(prompt);
		child.stdout.pipe(createWriteStream(join(out, `${name}.jsonl`)));
		child.stderr.pipe(createWriteStream(join(out, `${name}.err`)));
		const timer = setTimeout(() => spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"]), 15 * 60_000);
		child.once("close", (code) => {
			clearTimeout(timer);
			console.log(`${name}: exit ${code}`);
			done();
		});
	})));
} finally {
	spawnSync(process.execPath, [join(build.dist, "index.js"), "--stop-bridge"], { env: { ...process.env, ...env }, stdio: "inherit" });
	if (!hadPlugin) rmSync(plugin, { force: true });
}
