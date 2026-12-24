import { randomBytes } from "node:crypto";
import type { WebSocket } from "ws";
import { config, log } from "../config.js";
import { SharedContext } from "./context.js";
import type { CallLimits } from "../limits.js";
import type { Playtest } from "./playtest.js";
import {
	GizmoCloseCode,
	GizmoErrorCode,
	coerceToolResult,
	isResponse,
	type IncomingMessage,
	type JsonRpcResponse,
	type ProgressParams,
	type SessionRole,
	type ToolDefinition,
	type ToolResult,
} from "../protocol.js";

class GizmoError extends Error {
	constructor(readonly code: GizmoErrorCode, message: string) {
		super(message);
	}
}

export interface ProgressUpdate {
	progress: number;
	total?: number;
	message?: string;
}

// A plugin answers on whichever connection is open when it finishes, which may be a later one, or another bridge's.
// So an id names one call for good: no two connections or processes ever hand out the same one.
const ID_PREFIX = randomBytes(4).toString("hex");
let callsMade = 0;

interface PendingCall {
	name: string;
	resolve: (result: ToolResult) => void;
	reject: (err: Error) => void;
	timer: NodeJS.Timeout;
	timeoutMs: number;
	/** The latest it may still run, in epoch ms. Progress can't move it. */
	deadline: number;
	/** Stops listening for the caller giving up. */
	unlisten: () => void;
	onProgress?: (update: ProgressUpdate) => void;
}

/** One connected Studio window. */
export class Session {
	private readonly pending = new Map<string, PendingCall>();
	private closed = false;

	/** Bumped by the plugin whenever it changes the place. */
	revision?: number;
	/** The last revision the MCP client was told about, so notices only fire on a change. */
	reportedRevision?: number;

	role: SessionRole = "plugin";
	/** Set on a peer: the sessionId of the edit session whose playtest it belongs to. */
	linkId?: string;
	/** Set on a peer: the playtest it belongs to. */
	testId?: string;
	/** The process on the other end of the connection, once the operating system has said. */
	pid?: Promise<number | undefined>;
	/** Play Solo is one DataModel wearing both hats, so it answers to server and client alike. */
	alsoClient = false;
	/** Set on an edit session: its latest playtest, running or over. */
	test?: Playtest;
	/** Only the edit session's copy is ever used — peers reach it through their linkId. */
	context = new SharedContext();
	/** Libraries already shipped to this DataModel (name -> sha256 prefix), so unchanged libs aren't resent. */
	readonly shippedLibs = new Map<string, string>();

	constructor(
		private readonly socket: WebSocket,
		readonly sessionId: string,
		readonly placeId: string,
		public placeName: string,
		public tools: ToolDefinition[],
	) {}

	/** The live playtest's DataModels. */
	get peers(): { server?: Session; clients: Session[] } {
		return this.test ?? { clients: [] };
	}

	get isOpen(): boolean {
		return !this.closed;
	}

	get hasPendingCalls(): boolean {
		return this.pending.size > 0;
	}

	sendContextUpdate(message: string): void {
		if (this.isOpen && this.socket.readyState === this.socket.OPEN) this.socket.send(message);
	}

	getTool(name: string): ToolDefinition | undefined {
		return this.tools.find((tool) => tool.name === name);
	}

	call(name: string, args: unknown, onProgress?: (update: ProgressUpdate) => void, limits?: CallLimits): Promise<ToolResult> {
		// ws discards what is sent on a closing socket without saying so.
		if (this.closed || this.socket.readyState !== this.socket.OPEN) {
			return Promise.reject(new GizmoError(GizmoErrorCode.SessionClosed, `session for ${this.placeName} is closed`));
		}
		if (limits?.signal.aborted) return Promise.reject(limits.signal.reason as Error);

		callsMade += 1;
		const id = `${ID_PREFIX}-${callsMade}`;
		const timeoutMs = this.getTool(name)?.timeoutMs ?? config.callTimeoutMs;
		const deadline = limits?.deadline ?? Date.now() + config.maxCallMs;

		return new Promise<ToolResult>((resolve, reject) => {
			const callerEnded = () => this.abandon(id, limits!.signal.reason as Error);
			limits?.signal.addEventListener("abort", callerEnded, { once: true });
			const call: PendingCall = {
				name,
				resolve,
				reject,
				timeoutMs,
				deadline,
				timer: this.startTimer(id, timeoutMs, deadline),
				unlisten: () => limits?.signal.removeEventListener("abort", callerEnded),
			};
			if (onProgress) call.onProgress = onProgress;

			this.pending.set(id, call);
			const params = { name, arguments: args, remainingMs: Math.max(0, deadline - Date.now()) };
			this.socket.send(JSON.stringify({ jsonrpc: "2.0", id, method: "tool/call", params }));
		});
	}

	private startTimer(id: string, timeoutMs: number, deadline: number): NodeJS.Timeout {
		const leftMs = deadline - Date.now();
		return setTimeout(() => {
			const problem = leftMs < timeoutMs ? "did not finish before its deadline" : `did not respond within ${timeoutMs}ms`;
			this.abandon(id, new GizmoError(GizmoErrorCode.Timeout, `${this.pending.get(id)?.name} ${problem}`));
		}, Math.max(0, Math.min(timeoutMs, leftMs)));
	}

	/** Studio hears it first, so nothing of the call starts once its caller has been told it is over. */
	private abandon(id: string, reason: Error): void {
		const call = this.take(id);
		if (!call) return;
		if (this.socket.readyState === this.socket.OPEN) {
			this.socket.send(JSON.stringify({ jsonrpc: "2.0", method: "tool/cancel", params: { id } }));
		}
		call.reject(reason);
	}

	/** Ends the wait for a call. Whoever gets it back settles it. */
	private take(id: string): PendingCall | undefined {
		const call = this.pending.get(id);
		if (!call) return undefined;
		this.pending.delete(id);
		clearTimeout(call.timer);
		call.unlisten();
		return call;
	}

	handleMessage(msg: IncomingMessage): void {
		if (!isResponse(msg)) return;
		this.settle(msg);
	}

	/** A tool that reports progress is alive, so its timeout starts over. Its deadline stays. */
	handleProgress(params: ProgressParams): void {
		const id = String(params.id);
		const call = this.pending.get(id);
		if (!call) return;

		clearTimeout(call.timer);
		call.timer = this.startTimer(id, call.timeoutMs, call.deadline);

		const update: ProgressUpdate = { progress: params.progress };
		if (params.total !== undefined) update.total = params.total;
		if (params.message !== undefined) update.message = params.message;
		call.onProgress?.(update);
	}

	private settle(response: JsonRpcResponse): void {
		const id = String(response.id);
		const call = this.take(id);
		if (!call) {
			log(`ignoring a reply for unknown call ${response.id} from ${this.placeName}`);
			return;
		}

		if (response.error) {
			call.reject(new GizmoError(response.error.code, response.error.message));
			return;
		}

		// A reply can carry the place's revision alongside the result.
		const revision = (response.result as { revision?: unknown })?.revision;
		if (typeof revision === "number") this.revision = revision;

		call.resolve(coerceToolResult(response.result));
	}

	/** Rejects in-flight calls immediately rather than letting them ride out their timeouts. */
	dispose(reason: string): void {
		if (this.closed) return;
		this.closed = true;

		for (const id of [...this.pending.keys()]) this.take(id)?.reject(new GizmoError(GizmoErrorCode.SessionClosed, reason));
	}

	closeSocket(code: number = GizmoCloseCode.Superseded, reason = "superseded"): void {
		try {
			this.socket.close(code, reason);
		} catch {
			// already gone
		}
	}
}
