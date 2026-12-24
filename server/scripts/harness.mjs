// An isolated server, a real stdio MCP client and a stand-in for the Studio plugin, for tests and benchmarks.

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const SERVER_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CONNECT_TIMEOUT_MS = 10_000;
/** Studio has one id per machine for every place that was never saved, and its plugin retries after a second. */
const UNSAVED = { placeId: "00000000-unsaved", placeName: "Unsaved Place" };
const RETRY_MS = 1_000;
let nextPlaceId = 1_000;

/** The plugin's own tool definitions, as the snapshot test keeps them. */
export const pluginTools = JSON.parse(readFileSync(join(SERVER_ROOT, "plugin-tools.json"), "utf8"));

function freePort() {
	return new Promise((resolve, reject) => {
		const probe = createServer();
		probe.once("error", reject);
		probe.listen(0, "127.0.0.1", () => {
			const { port } = probe.address();
			probe.close(() => resolve(port));
		});
	});
}

/** A state folder and port nothing else uses, so a run never meets the person's own Gizmo. */
export async function sandbox() {
	const home = mkdtempSync(join(tmpdir(), "gizmo-harness-"));
	const port = await freePort();
	return {
		home,
		port,
		env: { ...process.env, GIZMO_HOME: home, GIZMO_PORT: String(port), GIZMO_NO_DAEMON: "1", GIZMO_MODE: "" },
		remove: () => rmSync(home, { recursive: true, force: true, maxRetries: 5 }),
	};
}

/** Spawns one server process and speaks MCP to it over stdio. */
export function startClient(box, { dist = join(SERVER_ROOT, "dist"), env = {} } = {}) {
	const child = spawn(process.execPath, [join(dist, "index.js")], {
		env: { ...box.env, ...env },
		stdio: ["pipe", "pipe", "pipe"],
	});
	const waiting = new Map();
	const notifications = [];
	let buffered = "";
	let nextId = 1;
	child.stderr.resume();
	child.stdout.on("data", (chunk) => {
		buffered += chunk;
		for (let end = buffered.indexOf("\n"); end >= 0; end = buffered.indexOf("\n")) {
			const message = JSON.parse(buffered.slice(0, end));
			buffered = buffered.slice(end + 1);
			if (message.id === undefined) {
				notifications.push(message);
				continue;
			}
			const { resolve, reject } = waiting.get(message.id);
			waiting.delete(message.id);
			if (message.error) reject(new Error(message.error.message));
			else resolve(message.result);
		}
	});

	const write = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
	/** The reply, which never comes once `cancel` was called on it. */
	const request = (method, params = {}) => {
		const id = nextId++;
		const reply = new Promise((resolve, reject) => {
			waiting.set(id, { resolve, reject });
			write({ id, method, params });
		});
		return Object.assign(reply, { cancel: () => write({ method: "notifications/cancelled", params: { requestId: id } }) });
	};

	return {
		notifications,
		request,
		initialize: async () => {
			const result = await request("initialize", {
				protocolVersion: "2025-03-26",
				capabilities: {},
				clientInfo: { name: "harness", version: "0" },
			});
			write({ method: "notifications/initialized" });
			return result;
		},
		execute: (args) => request("tools/call", { name: "execute", arguments: args }),
		stop: () =>
			new Promise((resolve) => {
				child.once("exit", resolve);
				child.kill();
			}),
	};
}

async function openSocket(box) {
	const deadline = Date.now() + CONNECT_TIMEOUT_MS;
	const tokenPath = join(box.home, "token");
	for (;;) {
		try {
			if (!existsSync(tokenPath)) throw new Error("no token yet");
			return await new Promise((resolve, reject) => {
				const socket = new WebSocket(`ws://127.0.0.1:${box.port}`);
				socket.once("open", () => resolve(socket));
				socket.once("error", reject);
			});
		} catch (err) {
			if (Date.now() > deadline) throw err;
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
	}
}

/**
 * Connects as a Studio window (or, with `role` and `linkId`, one of its playtest peers). Without a
 * `placeName` it is an unsaved place. `onCall` answers tool calls, after the libraries that came along
 * are stored, as in RunLuau.luau; `acknowledges: false` is a plugin from before it said so.
 */
export async function connectPlugin(box, { placeName, placeId, tools = pluginTools, onCall, acknowledges = true, ...hello } = {}) {
	const place = placeName === undefined ? UNSAVED : { placeName, placeId: placeId ?? String(nextPlaceId++) };
	const sessionId = randomUUID();
	const calls = [];
	const cancelled = [];
	const libs = new Map();
	let socket;

	const connect = async () => {
		socket = await openSocket(box);
		const token = readFileSync(join(box.home, "token"), "utf8").trim();
		const own = socket;
		const send = (message) => own.send(JSON.stringify({ jsonrpc: "2.0", ...message }));
		own.on("error", () => {}); // the server is often killed first

		const accepted = new Promise((resolve, reject) => {
			own.on("message", async (raw) => {
				const message = JSON.parse(raw.toString());
				if (message.id === 0 && message.method === undefined) {
					if (message.error) reject(new Error(message.error.message));
					else resolve(message.result);
					return;
				}
				if (message.method === "tool/cancel") cancelled.push(message.params.id);
				if (message.method !== "tool/call") return;
				const { name, arguments: args } = message.params;
				calls.push({ id: message.id, ...message.params });
				const syncs = name === "run_luau" && (args._libs !== undefined || args._libsDeleted !== undefined);
				for (const [lib, { source }] of Object.entries(args._libs ?? {})) libs.set(lib, source);
				for (const lib of args._libsDeleted ?? []) libs.delete(lib);
				if (args._defineLib) libs.set(args._defineLib.name, args._defineLib.source);
				const result = (await onCall?.(message.params)) ?? { content: [{ type: "text", text: "ok" }] };
				send({ id: message.id, result: syncs && acknowledges ? { ...result, libsSynced: true } : result });
			});
		});
		send({ id: 0, method: "session/hello", params: { token, protocolVersion: 3, sessionId, ...place, tools, ...hello } });
		return accepted;
	};
	const close = () =>
		new Promise((resolve) => {
			socket.once("close", resolve);
			socket.close();
		});

	return {
		sessionId,
		calls,
		cancelled,
		libs,
		welcome: await connect(),
		close,
		/** Loses the connection and comes back the way the plugin does: the same session, a second later. */
		drop: async () => {
			await close();
			return { back: new Promise((resolve) => setTimeout(resolve, RETRY_MS)).then(connect) };
		},
	};
}
