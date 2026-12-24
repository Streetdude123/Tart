// An isolated server, a real stdio MCP client and a stand-in for the Studio plugin, for tests and benchmarks.

import { spawn } from "node:child_process";
import { randomInt, randomUUID } from "node:crypto";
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

/** Picked at random: the system hands runs that go side by side the same one, as each lets go of it before its server starts. */
async function freePort() {
	for (;;) {
		const port = 10_000 + randomInt(22_000);
		const probe = createServer();
		const free = await new Promise((resolve) => {
			probe.once("error", () => resolve(false));
			probe.listen(port, "127.0.0.1", () => resolve(true));
		});
		if (!free) continue;
		await new Promise((resolve) => probe.close(resolve));
		return port;
	}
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
			// Its answer can cross a cancel.
			const waiter = waiting.get(message.id);
			waiting.delete(message.id);
			if (message.error) waiter?.reject(new Error(message.error.message));
			else waiter?.resolve(message.result);
		}
	});

	child.once("exit", () => {
		for (const { reject } of waiting.values()) reject(new Error("the server exited before it answered"));
		waiting.clear();
	});

	const write = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
	/** The reply, which never comes once `cancel` was called on it. */
	const request = (method, params = {}) => {
		const id = nextId++;
		const reply = new Promise((resolve, reject) => {
			if (child.exitCode !== null || child.signalCode !== null) throw new Error("the server has exited");
			waiting.set(id, { resolve, reject });
			write({ id, method, params });
		});
		const cancel = () => {
			waiting.delete(id);
			write({ method: "notifications/cancelled", params: { requestId: id } });
		};
		return Object.assign(reply, { cancel });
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
				if (child.exitCode !== null || child.signalCode !== null) return resolve();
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
 * are stored, as in RunLuau.luau; `acknowledges: false` is a plugin from before it said so. A call it was sent
 * before gets its first answer, as in Dispatch.luau, unless it's a plugin from before that.
 */
export async function connectPlugin(box, { placeName, placeId, tools = pluginTools, onCall, acknowledges = true, remembersCalls = true, ...hello } = {}) {
	const place = placeName === undefined ? UNSAVED : { placeName, placeId: placeId ?? String(nextPlaceId++) };
	const sessionId = randomUUID();
	const calls = [];
	const cancelled = [];
	const libs = new Map();
	const answers = new Map();
	const asked = new Map();
	let socket;

	const run = async (id, params) => {
		const { name, arguments: args } = params;
		calls.push({ id, ...params });
		const syncs = name === "run_luau" && (args._libs !== undefined || args._libsDeleted !== undefined);
		for (const [lib, { source }] of Object.entries(args._libs ?? {})) libs.set(lib, source);
		for (const lib of args._libsDeleted ?? []) libs.delete(lib);
		if (args._defineLib) libs.set(args._defineLib.name, args._defineLib.source);
		const result = (await onCall?.(params)) ?? { content: [{ type: "text", text: "ok" }] };
		return syncs && acknowledges ? { ...result, libsSynced: true } : result;
	};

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
				if (asked.has(message.id) && message.method === undefined) {
					asked.get(message.id)(message);
					asked.delete(message.id);
				}
				if (message.method !== "tool/call") return;
				const { id, params } = message;
				if (!remembersCalls || !answers.has(id)) answers.set(id, run(id, params));
				send({ id, result: await answers.get(id) });
			});
		});
		send({ id: 0, method: "session/hello", params: { token, protocolVersion: 3, sessionId, ...place, tools, remembersCalls, ...hello } });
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
		/** The server's reply to a request of the plugin's own. */
		request: (method, params) => {
			const id = `ask-${randomUUID()}`;
			const own = socket;
			const reply = new Promise((resolve) => asked.set(id, resolve));
			own.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
			return Object.assign(reply, { cancel: () => own.send(JSON.stringify({ jsonrpc: "2.0", method: "tool/cancel", params: { id } })) });
		},
		/** Comes back after the bridge itself went away. The plugin tries a second later, and then after two more. */
		back: (ms = RETRY_MS) => new Promise((resolve) => setTimeout(resolve, ms)).then(connect),
		/** Loses the connection and comes back the way the plugin does: the same session, a second later. */
		drop: async () => {
			await close();
			return { back: new Promise((resolve) => setTimeout(resolve, RETRY_MS)).then(connect) };
		},
	};
}
