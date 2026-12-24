import type { WebSocket } from "ws";
import { config, log } from "../config.js";
import { withinOwnTime, type CallLimits } from "../limits.js";
import { GizmoError, OpenCall, OpenCalls, nextCallId, settleCall, type AskedCall } from "./calls.js";
import { SharedContext } from "./context.js";
import type { LinkedPeers } from "./links.js";
import { framesOf } from "./parts.js";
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

export interface ProgressUpdate {
	progress: number;
	total?: number;
	message?: string;
}

/** One connected Studio window. */
export class Session {
	private pending = this.openCalls();
	private closed = false;
	/** Calls that were cancelled and haven't answered yet, so their code may still be running here. */
	readonly cancelled = new Set<string>();
	/** Whether this DataModel can say what became of a call it was sent before. An older plugin would run it again. */
	remembersCalls = false;
	/** Whether a message too large for one frame may be cut for it. */
	takesParts = false;

	/** Bumped by the plugin whenever it changes the place. */
	revision?: number;
	/** The last revision the MCP client was told about, so notices only fire on a change. */
	reportedRevision?: number;

	role: SessionRole = "plugin";
	/** Set on a peer: the sessionId of the edit session whose playtest it belongs to. */
	linkId?: string;
	/** Set on a peer: the playtest it belongs to. */
	testId?: string;
	/** Play Solo is one DataModel wearing both hats, so it answers to server and client alike. */
	alsoClient = false;
	/** Set on an edit session: its latest playtest, running or over. */
	test?: Playtest;
	/** Set on an edit session that relays for its playtest's DataModels. */
	links?: LinkedPeers;
	/** Set on a test client: its number, for as long as the playtest lasts. Before it joins, the one it says it has. */
	player?: number;
	/** The number Studio gave its player, which is its first choice. */
	studioPlayer?: number;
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

	notify(message: string): void {
		if (this.isOpen && this.socket.readyState === this.socket.OPEN) this.socket.send(message);
	}

	getTool(name: string): ToolDefinition | undefined {
		return this.tools.find((tool) => tool.name === name);
	}

	/** `asked` is the name the call already has, from wherever it was made. */
	call(name: string, args: unknown, onProgress?: (update: ProgressUpdate) => void, limits?: CallLimits, asked?: AskedCall): Promise<ToolResult> {
		if (this.closed) {
			return Promise.reject(new GizmoError(GizmoErrorCode.SessionClosed, `the Studio connection closed before ${name} was sent, so it didn't run`));
		}
		if (limits?.signal.aborted) {
			if (asked?.again) this.cancel(asked.id);
			return Promise.reject(limits.signal.reason as Error);
		}

		const tool = this.getTool(name);
		const timeoutMs = tool?.timeoutMs ?? config.callTimeoutMs;
		const within = withinOwnTime(limits ?? { signal: new AbortController().signal, deadline: Date.now() + config.maxCallMs }, tool, args);
		return new Promise<ToolResult>((resolve, reject) => {
			const call = new OpenCall(asked?.id ?? nextCallId(), name, args, timeoutMs, within, this.pending, resolve, reject, onProgress);
			call.sent = asked?.again === true;
			if (call.sent) settleCall(this, call, asked?.here === true);
			else this.sendCall(call);
		});
	}

	/** `again` when it may have been sent before. See `here` in AskedCall. */
	private sendCall(call: OpenCall, again?: true | "here"): void {
		// ws discards what is sent on a closing socket without saying so. The call then waits here for the next connection.
		if (this.socket.readyState !== this.socket.OPEN) return;
		call.sent = true;
		const params = { name: call.name, arguments: call.args, remainingMs: Math.max(0, call.deadline - Date.now()), again };
		const message = JSON.stringify({ jsonrpc: "2.0", id: call.id, method: "tool/call", params });
		for (const frame of this.takesParts ? framesOf(Buffer.from(message)) : [message]) this.socket.send(frame.toString());
	}

	/** Tells the DataModel nobody waits for this call any more. */
	cancel(id: string): void {
		this.cancelled.add(id);
		if (this.socket.readyState === this.socket.OPEN) {
			this.socket.send(JSON.stringify({ jsonrpc: "2.0", method: "tool/cancel", params: { id } }));
		}
	}

	private openCalls(): OpenCalls {
		return new OpenCalls((id) => this.cancel(id));
	}

	/** Takes over a call from an earlier connection. */
	resume(call: OpenCall, again?: true | "here"): void {
		call.move(this.pending);
		this.sendCall(call, again);
	}

	handleMessage(msg: IncomingMessage): void {
		if (!isResponse(msg)) return;
		this.settle(msg);
	}

	/** A tool that reports progress is alive, so its timeout starts over. Its deadline stays. */
	handleProgress(params: ProgressParams): void {
		const call = this.pending.get(String(params.id));
		if (!call) return;
		call.alive();

		const update: ProgressUpdate = { progress: params.progress };
		if (params.total !== undefined) update.total = params.total;
		if (params.message !== undefined) update.message = params.message;
		call.onProgress?.(update);
	}

	private settle(response: JsonRpcResponse): void {
		const call = this.pending.get(String(response.id));
		if (!call) {
			if (this.cancelled.delete(String(response.id))) return;
			log(`ignoring a reply for unknown call ${response.id} from ${this.placeName}`);
			return;
		}
		if (response.error) {
			call.fail(response.error.code, response.error.message);
			return;
		}

		// A reply can carry the place's revision alongside the result.
		const revision = (response.result as { revision?: unknown })?.revision;
		if (typeof revision === "number") this.revision = revision;

		const result = coerceToolResult(response.result);
		if (typeof response.job === "object" && response.job !== null) result.job = response.job as Record<string, unknown>;
		call.succeed(result);
	}

	/** Rejects in-flight calls immediately rather than letting them ride out their timeouts. */
	dispose(reason: string): void {
		for (const call of [...this.release().values()]) call.fail(GizmoErrorCode.SessionClosed, reason);
	}

	/** Closes it and hands over the calls it hasn't answered, for whoever knows what becomes of them. */
	release(): OpenCalls {
		if (!this.closed) {
			this.closed = true;
			this.links?.closeAll();
		}
		const calls = this.pending;
		this.pending = this.openCalls();
		return calls;
	}

	closeSocket(code: number = GizmoCloseCode.Superseded, reason = "superseded"): void {
		try {
			this.socket.close(code, reason);
		} catch {
			// already gone
		}
	}
}
