// One simulated Studio window with both products' plugins in it, answering run_luau from sim/Edit.luau and nothing else.

import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import WebSocket from "ws";
import { freePort } from "../../harness.mjs";
import { FIXTURE } from "../../live/build.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const RETRY_MS = 250;
const NOT_HERE = "This Studio is a simulator: only run_luau and what is built on it work, in edit.";

const reply = (text, isError = false) => ({ content: [{ type: "text", text }], ...(isError && { isError }) });

/** `builds` are prepared builds, each with a `home` and `port` of the simulation's own. Each comes with its plugin's folder. */
export async function openWindow(builds) {
	const places = await Promise.all(builds.map((build) => startLune(build)));
	// One place for both products, as in Studio: the first build's Lune holds it, and runs the other's snippets with its own helpers.
	const plugins = await Promise.all(builds.map((build) => plugIn(build, places[0].port)));
	return {
		close() {
			for (const plugin of plugins) plugin.close();
			for (const place of places) place.child.kill();
		},
	};
}

async function startLune(build) {
	const port = await freePort();
	const config = { port, globalName: build.product.toLowerCase(), query: join(build.plugin, "Lib", "Query.luau"), serialize: join(build.plugin, "Exec", "Serialize.luau") };
	const child = spawn("lune", ["run", join(HERE, "Edit"), JSON.stringify(config)], { stdio: ["ignore", "pipe", "pipe"] });
	let errors = "";
	child.stderr.on("data", (chunk) => (errors += chunk));
	await new Promise((resolve, reject) => {
		createInterface({ input: child.stdout }).on("line", (line) => line === "ready" && resolve());
		child.once("exit", () => reject(new Error(`the simulated place didn't start: ${errors}`)));
	});
	return { child, port };
}

/** The tools the product's plugin offers, read from its source. */
export function toolsOf(build) {
	return JSON.parse(execFileSync("lune", ["run", join(HERE, "..", "tools")], { cwd: build.repo, encoding: "utf8", maxBuffer: 1 << 26 }));
}

async function plugIn(build, placePort) {
	const { PROTOCOL_VERSION } = await import(pathToFileURL(join(build.dist, "protocol.js")));
	const tools = toolsOf(build);
	const sessionId = randomUUID();
	let socket;
	let closed = false;

	const answer = async ({ name, arguments: args }) => {
		if (name !== "run_luau") return reply(NOT_HERE, true);
		if (args._defineLib || args._libs) return reply("The simulator keeps no libraries.", true);
		if (args.context && args.context !== "plugin") return reply("No playtest is running.", true);
		const response = await fetch(`http://127.0.0.1:${placePort}`, { method: "POST", body: args.code });
		const { ok, text, value, logs } = await response.json();
		const whole = [ok ? text : `error: ${text}`, ...(logs.length ? ["logs:", ...logs] : [])].join("\n");
		return ok ? { ...reply(whole), structuredContent: { ok, value: value ?? text, logs } } : reply(whole, true);
	};

	// Dials until it is let in, and again whenever the server goes, as the plugins do.
	const dial = () => {
		if (closed) return;
		const tokenPath = join(build.home, "token");
		if (!existsSync(tokenPath)) return void setTimeout(dial, RETRY_MS);
		socket = new WebSocket(`ws://127.0.0.1:${build.port}`);
		const own = socket;
		const send = (message) => own.send(JSON.stringify({ jsonrpc: "2.0", ...message }));
		own.on("error", () => {});
		own.on("close", () => setTimeout(dial, RETRY_MS));
		own.on("open", () => {
			const token = readFileSync(tokenPath, "utf8").trim();
			send({ id: 0, method: "session/hello", params: { token, protocolVersion: PROTOCOL_VERSION, sessionId, placeId: "00000000-unsaved", placeName: FIXTURE, tools } });
		});
		own.on("message", async (raw) => {
			const text = raw.toString();
			if (!text.startsWith("{")) return;
			const { id, method, params } = JSON.parse(text);
			if (method === "tool/call") send({ id, result: await answer(params) });
		});
	};
	dial();
	return {
		close() {
			closed = true;
			socket?.terminate();
		},
	};
}
