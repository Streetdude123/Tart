import type { WebSocket } from "ws";
import { config, log } from "../config.js";
import { GizmoError, OpenCall } from "./calls.js";
import { SharedContext } from "./context.js";
import type { LinkedPeers } from "./links.js";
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
	private pending = new Map<string, OpenCall>();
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
	/** Set on an edit session that relays for its playtest's DataModels. */
	links?: LinkedPeers;
	/** Set on a peer whose number isn't just its turn to connect: clients are numbered from the lowest. */
	seat?: number;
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

	call(name: string, args: unknown, onProgress?: (update: ProgressUpdate) => void): Promise<ToolResult> {
		if (this.closed) {
			return Promise.reject(new GizmoError(GizmoErrorCode.SessionClosed, `session for ${this.placeName} is closed`));
		}

		const timeoutMs = this.getTool(name)?.timeoutMs ?? config.callTimeoutMs;
		return new Promise<ToolResult>((resolve, reject) => {
			this.sendCall(new OpenCall(name, args, timeoutMs, this.pending, resolve, reject, onProgress));
		});
	}

	/** `again` asks only for the answer: a plugin that has forgotten the call by now says so rather than run it. */
	private sendCall({ id, name, args }: OpenCall, again?: true): void {
		this.socket.send(JSON.stringify({ jsonrpc: "2.0", id, method: "tool/call", params: { name, arguments: args, again } }));
	}

	/** Takes over a call from this DataModel's last connection, and asks for it unless its answer is on the way. */
	resume(call: OpenCall, ask?: "first" | "again"): void {
		call.move(this.pending);
		if (ask) this.sendCall(call, ask === "again" || undefined);
	}

	handleMessage(msg: IncomingMessage): void {
		if (!isResponse(msg)) return;
		this.settle(msg);
	}

	/** A tool that reports progress is alive, so its timeout starts over. */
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

		call.succeed(coerceToolResult(response.result));
	}

	/** Rejects in-flight calls immediately rather than letting them ride out their timeouts. */
	dispose(reason: string): void {
		for (const call of [...this.release().values()]) call.fail(GizmoErrorCode.SessionClosed, reason);
	}

	/** Closes it and hands over the calls it hasn't answered, for whoever knows what becomes of them. */
	release(): Map<string, OpenCall> {
		if (!this.closed) {
			this.closed = true;
			this.links?.closeAll();
		}
		const calls = this.pending;
		this.pending = new Map();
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
