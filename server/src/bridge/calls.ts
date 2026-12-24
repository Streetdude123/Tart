import { randomBytes } from "node:crypto";
import type { ProgressUpdate, Session } from "./session.js";
import { GizmoErrorCode, type ToolResult } from "../protocol.js";

export class GizmoError extends Error {
	constructor(readonly code: GizmoErrorCode, message: string) {
		super(message);
	}
}

// A plugin answers on whichever connection is open when it finishes, which may be a later one, or another bridge's.
// So an id names one call for good: no two connections or processes ever hand out the same one.
const ID_PREFIX = `${randomBytes(4).toString("hex")}-`;
let callsMade = 0;

function nextId(): string {
	callsMade += 1;
	return `${ID_PREFIX}${callsMade}`;
}

/** A plugin that loses its connection dials again after 1s, then after 2s more. */
const RETURN_MS = 3_500;

/** One call, from when it's made until it ends, over however many connections that takes. */
export class OpenCall {
	id = nextId();
	private timer?: NodeJS.Timeout;

	constructor(
		readonly name: string,
		readonly args: unknown,
		private readonly timeoutMs: number,
		/** The calls it is waiting among, which change with the connection. */
		private among: Map<string, OpenCall>,
		private readonly resolve: (result: ToolResult) => void,
		private readonly reject: (err: Error) => void,
		readonly onProgress?: (update: ProgressUpdate) => void,
	) {
		among.set(this.id, this);
		this.alive();
	}

	/** Its time starts over. */
	alive(): void {
		clearTimeout(this.timer);
		this.timer = setTimeout(() => {
			this.fail(GizmoErrorCode.Timeout, `${this.name} did not respond within ${this.timeoutMs}ms`);
		}, this.timeoutMs);
	}

	move(among: Map<string, OpenCall>): void {
		this.among.delete(this.id);
		this.among = among;
		among.set(this.id, this);
	}

	/** For one that never arrived. Under its old number it would arrive after later ones. */
	renumber(): void {
		this.among.delete(this.id);
		this.id = nextId();
		this.among.set(this.id, this);
	}

	succeed(result: ToolResult): void {
		this.end();
		this.resolve(result);
	}

	fail(code: GizmoErrorCode, reason: string): void {
		this.end();
		this.reject(new GizmoError(code, reason));
	}

	private end(): void {
		clearTimeout(this.timer);
		this.among.delete(this.id);
	}
}

/**
 * The calls of DataModels whose connection dropped. A DataModel that comes back lists the calls it knows in its
 * hello, which settles what became of each: it is the only one that knows whether a call ran.
 */
export class DroppedCalls {
	private readonly held = new Map<string, { calls: Map<string, OpenCall>; giveUp: NodeJS.Timeout }>();

	hold(session: Session, reason: string): void {
		const calls = session.release();
		if (calls.size === 0) return;
		const giveUp = setTimeout(() => {
			this.held.delete(session.sessionId);
			for (const call of [...calls.values()]) call.fail(GizmoErrorCode.SessionClosed, unsure(call, reason));
		}, RETURN_MS);
		giveUp.unref();
		this.held.set(session.sessionId, { calls, giveUp });
	}

	/** `known` is the hello's `calls`: what became of each call it remembers. An older plugin sends none. */
	giveBack(session: Session, known: unknown): void {
		const back = this.held.get(session.sessionId);
		if (!back) return;
		this.held.delete(session.sessionId);
		clearTimeout(back.giveUp);

		const states = new Map(Object.entries(known && typeof known === "object" ? known : {}));
		// Calls arrive in the order they're numbered, so one after the newest it knows never got there. One before
		// that was forgotten, and sending it again could run it twice.
		const newest = Math.max(0, ...[...states.keys()].filter((id) => id.startsWith(ID_PREFIX)).map(numberOf));
		for (const call of [...back.calls.values()]) {
			const state = states.get(call.id);
			if (state === "running") session.resume(call);
			else if (state === "finished") session.resume(call, "again");
			else if (known && state === undefined && numberOf(call.id) > newest) {
				call.renumber();
				session.resume(call, "first");
			} else if (state === "unkept") {
				call.fail(GizmoErrorCode.SessionClosed, `${call.name} ran to its end while the Studio connection was down, and its answer was too large to keep. Don't repeat it to find out whether it ran`);
			} else call.fail(GizmoErrorCode.SessionClosed, unsure(call, "the Studio connection dropped"));
		}
	}
}

function numberOf(id: string): number {
	return Number(id.slice(id.indexOf("-") + 1));
}

function unsure(call: OpenCall, reason: string): string {
	return `${reason} before ${call.name} answered, so it may or may not have run. Check before repeating it`;
}
