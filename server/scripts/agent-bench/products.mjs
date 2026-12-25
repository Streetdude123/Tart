// The four products an agent is tried with: how Claude Code is told to start each, and what an agent may not reach through it.

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { stdioClient } from "../harness.mjs";
import { FIXTURE, IS_FIXTURE, REPO, pluginFile } from "../live/build.mjs";
import { Roblox } from "../live/products.mjs";
import { Refused, serverEnv, sleep } from "../live/studio.mjs";

/** Which product is being tried, so that the others' plugins stay out of its playtests. */
export const TRYING = "TartLiveTrying";
const CHRRXS_VERSION = "3.7.0";
const CHRRXS_PORT = 58741;
const CONNECTED_WITHIN_MS = 60_000;

/** What costs money, reaches the web or another place, or leaves something behind on the account or in Studio's settings. */
const KEPT_FROM = {
	roblox: [
		"auto_setup_avatar", "close_place", "create_skill", "edit_skill", "generate_animation", "generate_animation_from_video", "generate_avatar", "generate_material", "generate_mesh",
		"generate_procedural_model", "generate_scene", "generate_texture", "insert_asset", "open_cloud_invoke", "open_place", "open_plugin", "request_permission_change", "save_place",
		"segment_mesh", "store_image", "subagent", "submit_feedback", "upload_image",
	],
	chrrxs: ["generate_model", "insert_asset", "manage_experience", "manage_instance", "manage_monetization", "set_network_profile", "upload_asset"],
};

/** Tart, or the Gizmo it came from. Its bridge is a process of its own, which agents' servers join. */
export function codeMode(build) {
	const prefix = `${build.product.toUpperCase()}_`;
	const env = Object.fromEntries(Object.entries(serverEnv(build)).filter(([name]) => name.startsWith(prefix)));
	return { label: build.label, builtFrom: `${build.product} ${build.builtFrom}`, server: { command: process.execPath, args: [join(build.dist, "index.js")], env }, blocked: [] };
}

const refuseOthers = (names) => {
	const others = names.filter((name) => !IS_FIXTURE.test(name));
	if (others.length > 0) throw new Refused(`${others.join(", ")} is open in Studio, and an agent could reach it; close it and run again with the same --out`);
	if (names.length !== 1) throw new Refused(names.length === 0 ? `it doesn't see ${FIXTURE}` : `it sees ${names.length} windows`);
};

/** Studio's own server, which is as old as Studio. It reaches every window, so it also says whether another place is open. */
export class RobloxServer {
	label = "roblox";
	blocked = KEPT_FROM.roblox;
	server = process.platform === "win32" ? { command: "cmd.exe", args: ["/c", "%LOCALAPPDATA%\\Roblox\\mcp.bat"] } : { command: "/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP", args: [] };
	#own = new Roblox();

	async open() {
		await this.#own.open();
		const { name, version } = this.#own.hello.serverInfo;
		this.builtFrom = `${name} ${version}`;
		await this.#own.connect(CONNECTED_WITHIN_MS);
	}

	async ready() {
		const reply = await this.#own.client.request("tools/call", { name: "list_roblox_studios", arguments: {} });
		refuseOthers(JSON.parse(reply.content[0].text).studios.map(({ name }) => name));
	}

	close() {
		return this.#own.close();
	}
}

const chrrxsFolder = join(REPO, ".local", "chrrxs", "node_modules", "@chrrxs", "robloxstudio-mcp");

/** Its published package, with the option its README gives for coding agents. The first process has the port, and agents' forward to it. */
export class Chrrxs {
	label = "chrrxs";
	blocked = KEPT_FROM.chrrxs;
	#own;

	constructor() {
		if (!existsSync(chrrxsFolder)) throw new Refused(`npm install --ignore-scripts @chrrxs/robloxstudio-mcp@${CHRRXS_VERSION} in ${join(REPO, ".local", "chrrxs")} first`);
		const { version } = JSON.parse(readFileSync(join(chrrxsFolder, "package.json"), "utf8"));
		if (version !== CHRRXS_VERSION) throw new Refused(`Chrrxs is ${version}, not ${CHRRXS_VERSION}`);
		this.builtFrom = `@chrrxs/robloxstudio-mcp ${version} --compact`;
		// Its own token, so none is written in the person's home folder.
		this.server = { command: process.execPath, args: [join(chrrxsFolder, "dist", "index.js"), "--compact"], env: { ROBLOX_STUDIO_PORT: String(CHRRXS_PORT), ROBLOX_STUDIO_AUTH_TOKEN: randomBytes(32).toString("hex") } };
	}

	/** Its plugin as published, but for a line that keeps it out of the other products' playtests. */
	static preparePlugin() {
		const source = readFileSync(join(chrrxsFolder, "studio-plugin", "MCPPlugin.rbxmx"), "utf8");
		const entry = "<![CDATA[-- Compiled with roblox-ts";
		if (source.split(`<string name="Name">MCPPlugin</string>`).length !== 2 || source.indexOf(entry) < 0) throw new Refused("Chrrxs' plugin isn't built the way it was");
		const gate = `do
	local RunService = game:GetService("RunService")
	if not RunService:IsEdit() then
		while workspace:GetAttribute("${FIXTURE}") == nil do task.wait() end
		if workspace:GetAttribute("${TRYING}") ~= "chrrxs" then return end
	end
end
`;
		mkdirSync(dirname(pluginFile("chrrxs")), { recursive: true });
		writeFileSync(pluginFile("chrrxs"), source.replace(entry, () => `<![CDATA[${gate}-- Compiled with roblox-ts`));
	}

	/** Before Studio opens, or its plugin fills the output with errors that an agent then reads. */
	async start() {
		this.#own = stdioClient(this.server.command, this.server.args, { env: { ...process.env, ...this.server.env } });
		await this.#own.initialize();
	}

	async open() {
		for (const until = Date.now() + CONNECTED_WITHIN_MS; ; await sleep(500)) {
			const reply = await this.#call("execute_luau", { code: "return game.Name" }).catch((err) => err.message);
			if (reply.includes(FIXTURE)) return;
			if (Date.now() > until) throw new Refused(`Chrrxs' plugin never connected: ${reply.slice(0, 200)}`);
		}
	}

	async #call(name, args) {
		const reply = await this.#own.request("tools/call", { name, arguments: args });
		return (reply.content ?? []).map((block) => block.text ?? "").join("\n");
	}

	async ready() {
		const reply = await this.#call("execute_luau", { code: "return game.Name" });
		if (!reply.includes(FIXTURE)) throw new Refused(`Chrrxs doesn't reach ${FIXTURE}: ${reply.slice(0, 200)}`);
	}

	async close() {
		await this.#own?.stop();
	}
}
