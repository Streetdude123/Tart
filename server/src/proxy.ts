import WebSocket from "ws";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import { config, log } from "./config.js";
import { currentToken } from "./auth.js";
import { GizmoCloseCode, PROTOCOL_VERSION, type JsonRpcResponse } from "./protocol.js";
import type { AskedCall } from "./bridge/calls.js";
import { framesOf } from "./bridge/parts.js";
import { LostError, NotSentError, RefusedError } from "./bridge-link.js";
import type { CallLimits } from "./limits.js";
import type { ToolService } from "./mcp.js";
import type { ProgressUpdate } from "./bridge/session.js";

const STOP_TIMEOUT_MS = 5_000;
const MB = 1024 * 1024;

/** What a bridge says it can do. One from before a field doesn't send it. */
interface Welcome {
	keepsNames?: boolean;
	parts?: boolean;
	maxMessageBytes?: number;
}

interface Pending {
	resolve: (result: unknown) => void;
	reject: (err: Error) => void;
	onProgress?: (update: ProgressUpdate) => void;
	unlisten?: () => void;
}

function lostMessage(reason: string): string {
	return `The connection to Gizmo's bridge was lost before this call answered (${reason}), so it may or may not have run. Check before repeating it.`;
}

/**
 * A ToolService that forwards everything to the primary Gizmo over its bridge socket. Resolves
 * once the primary has accepted the hello; `onClose` fires once, when the primary goes away.
 */
export function connectProxy(onClose: () => void): Promise<ToolService> {
	return new Promise((resolve, reject) => {
		// The bridge decides how much it takes from Studio. A limit here would only drop every call this process has open.
		const socket = new WebSocket(`ws://${config.host}:${config.port}`, { maxPayload: 0 });
		const pending = new Map<number, Pending>();
		const listeners = new Set<() => void>();
		let nextId = 1;
		let ready = false;
		let bridge: Welcome = {};
		let dropped = false;

		const request = (method: string, params: unknown, onProgress?: (update: ProgressUpdate) => void, signal?: AbortSignal) =>
			new Promise<unknown>((resolveCall, rejectCall) => {
				// ws discards what is sent on a closing socket without saying so.
				if (socket.readyState !== WebSocket.OPEN) {
					drop("connection closed");
					rejectCall(new NotSentError("the bridge connection is closed"));
					return;
				}
				const id = nextId++;
				const message = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
				const limit = (bridge.parts && bridge.maxMessageBytes) || config.maxFrameBytes;
				// Sent anyway, it would cost this process its connection, and everything else it is waiting for.
				if (message.length > limit) {
					rejectCall(new Error(`It is ${Math.ceil(message.length / MB)} MB and Gizmo's bridge takes ${Math.floor(limit / MB)} MB, so nothing was sent to Studio`));
					return;
				}
				// The bridge still answers: it knows what the call got done, and lets it clean up first.
				const cancel = () => socket.send(JSON.stringify({ jsonrpc: "2.0", method: "proxy/cancel", params: { id } }));
				const unlisten = () => signal?.removeEventListener("abort", cancel);
				pending.set(id, { resolve: resolveCall, reject: rejectCall, onProgress, unlisten });
				for (const frame of bridge.parts ? framesOf(message) : [message]) {
					socket.send(frame, (err) => {
						if (err) drop(err.message);
					});
				}
				if (signal?.aborted) cancel();
				else signal?.addEventListener("abort", cancel, { once: true });
			});

		socket.on("open", () => {
			void request("session/hello", { token: currentToken(), role: "proxy", protocolVersion: PROTOCOL_VERSION }).then(
				(welcome) => {
					ready = true;
					bridge = welcome as Welcome;
					log(`port ${config.port} is taken — proxying to the primary Gizmo`);
					resolve({
						list: async () => (await request("proxy/list", {}) as { tools: Tool[] }).tools,
						call: async (name, args, onProgress, limits, asked?: AskedCall) => {
							// An older bridge would run it a second time.
							if (asked?.again && !bridge.keepsNames) throw new Error(lostMessage("the next one is an older build"));
							const params = { name, arguments: args, remainingMs: limits && limits.deadline - Date.now(), asked };
							return (await request("proxy/call", params, onProgress, limits?.signal) as { result: CallToolResult }).result;
						},
						onChanged: (listener) => void listeners.add(listener),
						offChanged: (listener) => void listeners.delete(listener),
					});
				},
				(err: Error) => reject(ready || dropped ? err : new RefusedError(`the one on port ${config.port} refused this session (${err.message})`)),
			);
		});

		socket.on("message", (raw) => {
			const msg = JSON.parse(raw.toString()) as JsonRpcResponse & { method?: string; params?: Record<string, unknown> };
			if (msg.method === "proxy/changed") {
				for (const listener of listeners) listener();
				return;
			}
			if (msg.method === "proxy/progress") {
				const { id, ...update } = msg.params ?? {};
				pending.get(id as number)?.onProgress?.(update as unknown as ProgressUpdate);
				return;
			}
			const waiter = pending.get(msg.id as number);
			if (!waiter) return;
			pending.delete(msg.id as number);
			waiter.unlisten?.();
			if (msg.error) waiter.reject(new Error(msg.error.message));
			else waiter.resolve(msg.result);
		});

		const drop = (reason: string) => {
			if (dropped) return;
			dropped = true;
			const message = lostMessage(reason);
			for (const waiter of pending.values()) {
				waiter.unlisten?.();
				waiter.reject(bridge.keepsNames ? new LostError(message) : new Error(message));
			}
			pending.clear();
			if (ready) onClose();
			else reject(new Error(reason));
		};
		socket.on("close", () => drop("connection closed"));
		socket.on("error", (err) => drop(err.message));
	});
}

/** Asks whatever bridge holds the port to quit, and says how that went. Only a Gizmo that shares our token will. */
export function stopBridge(): Promise<string> {
	return new Promise((resolve) => {
		const socket = new WebSocket(`ws://${config.host}:${config.port}`, { handshakeTimeout: STOP_TIMEOUT_MS });
		const finish = (outcome: string) => {
			clearTimeout(timer);
			resolve(outcome);
			socket.terminate();
		};
		const timer = setTimeout(() => finish(`Port ${config.port} is held by something that isn't answering as Gizmo.`), STOP_TIMEOUT_MS);
		const send = (id: string, method: string, params: unknown) => socket.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));

		socket.on("open", () => send("hello", "session/hello", { token: currentToken(), role: "proxy", protocolVersion: PROTOCOL_VERSION }));
		socket.on("message", (raw) => {
			const reply = JSON.parse(raw.toString()) as JsonRpcResponse;
			if (reply.error) finish(`The bridge on port ${config.port} didn't stop: ${reply.error.message}`);
			else if (reply.id === "hello") send("stop", "bridge/stop", {});
		});
		socket.on("close", (code) =>
			finish(code === GizmoCloseCode.Stopping ? "The bridge has stopped." : `The bridge closed the connection without stopping (code ${code}).`),
		);
		socket.on("error", (err: NodeJS.ErrnoException) =>
			finish(err.code === "ECONNREFUSED" ? "No bridge is running." : `Couldn't reach the bridge: ${err.message}`),
		);
	});
}
