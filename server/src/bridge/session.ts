import type { WebSocket } from "ws";
import { config, log } from "../config.js";
import { withinOwnTime, type CallLimits } from "../limits.js";
import { TartError, OpenCall, OpenCalls, nextCallId, settleCall, type AskedCall, type Origin } from "./calls.js";
import { SharedContext } from "./context.js";
import type { LinkedPeers, LinkedSocket } from "./links.js";
import { sendInFrames } from "./parts.js";
import type { Playtest } from "./playtest.js";
import { Playtests } from "./playtests.js";
import { withLaunch } from "./ready.js";
import {
	TartCloseCode,
	TartErrorCode,
	coerceToolResult,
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

/** A connection by its ports, both on this computer. */
export interface Connection {
	/** Its other end's own, which no other connection to us has meanwhile. */
	port: number;
	to: number;
	process?: Promise<number | undefined>;
}

/** What replies call a playtest's DataModel. */
export const sideOf = ({ role, player }: Pick<Session, "role" | "player">): string => (role === "server" ? "the server" : `client ${player}`);

/** One connected Studio window. */
export class Session {
	private pending = this.openCalls();
	private closed = false;
	/** Calls that were cancelled and haven't answered yet, so their code may still be running here, or be putting things back. */
	readonly cancelled = new Map<string, Origin>();

	/** Set on an edit session: the ports of its connection, and the process at its other end once somebody asked. */
	from?: Connection;
	/** Tart is closing its window, so it isn't coming back. */
	isEnding = false;
	role: SessionRole = "plugin";
	/** Set on a peer: the sessionId of the edit session whose playtest it belongs to. */
	linkId?: string;
	/** Set on an edit session: the playtest it says it is running. */
	testId?: string;
	/** Play Solo is one DataModel wearing both hats, so it answers to server and client alike. */
	alsoClient = false;
	/** Only the edit session's are ever used. */
	tests = new Playtests();
	/** Set on a playtest's DataModel: how it got here, which knows the playtest. */
	link?: LinkedSocket;
	/** Set on an edit session that relays for its playtest's DataModels. */
	links?: LinkedPeers;
	/** Set on a test client: its number, for as long as the playtest lasts. */
	player?: number;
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

	/** The playtest that calls are about, running or over. */
	get test(): Playtest | undefined {
		return this.tests.current;
	}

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

	/** What the call that a request of its own names brought along, which it still has while it cleans up. */
	originOf(call: unknown): Origin {
		return this.pending.get(String(call))?.origin ?? this.cancelled.get(String(call)) ?? {};
	}

	/** The agent's own call that this one is part of. */
	outermost(call: unknown): string {
		return this.originOf(call).outer ?? String(call);
	}

	/** The connection that is this DataModel's alone, if it has one. */
	get own(): Connection | undefined {
		return this.link ? this.link.from : this.from;
	}

	notify(message: string): void {
		if (this.isOpen && this.socket.readyState === this.socket.OPEN) sendInFrames(this.socket, message);
	}

	getTool(name: string): ToolDefinition | undefined {
		return this.tools.find((tool) => tool.name === name);
	}

	/** `asked` is the name the call already has, from wherever it was made. */
	call(name: string, args: unknown, onProgress?: (update: ProgressUpdate) => void, limits?: CallLimits, asked?: AskedCall): Promise<ToolResult> {
		if (this.closed) {
			return Promise.reject(new TartError(TartErrorCode.SessionClosed, `the Studio connection closed before ${name} was sent, so it didn't run`));
		}
		if (limits?.signal.aborted) {
			if (asked?.again) this.cancel(asked.id, asked);
			return Promise.reject(limits.signal.reason as Error);
		}

		const tool = this.getTool(name);
		const timeoutMs = tool?.timeoutMs ?? config.callTimeoutMs;
		const within = withinOwnTime(limits ?? { signal: new AbortController().signal, deadline: Date.now() + config.maxCallMs }, tool, args);
		return new Promise<ToolResult>((resolve, reject) => {
			const call = new OpenCall(asked?.id ?? nextCallId(), name, args, timeoutMs, within, this.pending, resolve, reject, onProgress, asked);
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
		sendInFrames(this.socket, message);
	}

	/** Tells the DataModel nobody waits for this call any more. */
	cancel(id: string, origin: Origin = {}): void {
		this.cancelled.set(id, origin);
		if (this.socket.readyState === this.socket.OPEN) {
			this.socket.send(JSON.stringify({ jsonrpc: "2.0", method: "tool/cancel", params: { id } }));
		}
	}

	private openCalls(): OpenCalls {
		return new OpenCalls((id, origin) => this.cancel(id, origin));
	}

	/** Takes over a call from an earlier connection. */
	resume(call: OpenCall, again?: true | "here"): void {
		call.move(this.pending);
		this.sendCall(call, again);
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

	handleReply(response: JsonRpcResponse): void {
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

		const result = coerceToolResult(response.result);
		if (typeof response.job === "object" && response.job !== null) result.job = response.job as Record<string, unknown>;
		call.succeed(withLaunch(this.tests.started, call.id, result));
	}

	/** Rejects in-flight calls immediately rather than letting them ride out their timeouts. */
	dispose(reason: string): void {
		for (const call of [...this.release().values()]) call.fail(TartErrorCode.SessionClosed, reason);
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

	closeSocket(code: number = TartCloseCode.Superseded, reason = "superseded"): void {
		try {
			this.socket.close(code, reason);
		} catch {
			// already gone
		}
	}
}
