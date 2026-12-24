import { config } from "./config.js";
import type { ToolDefinition } from "./protocol.js";

/** Long enough to stop a playtest, short enough that a caller who gave up isn't kept waiting. */
export const CLEANUP_MS = 15_000;

/** What ends a call from its caller's side. Handed down whole, so every layer stops at the same moment for the same reason. */
export interface CallLimits {
	/** Aborts when the caller gives up or time is over. Its reason is an Error that says which. */
	readonly signal: AbortSignal;
	/** The latest the call may still run, in epoch ms. Known ahead, for whoever is too far away to hear the signal. */
	readonly deadline: number;
}

/** The limits of one request. `close` it once the request is answered. */
export class RequestLimits implements CallLimits {
	readonly signal: AbortSignal;
	readonly deadline: number;
	private readonly ending = new AbortController();
	private readonly timer: NodeJS.Timeout;

	constructor(private readonly caller?: AbortSignal, withinMs: number = config.maxCallMs) {
		const ms = Math.min(withinMs, config.maxCallMs);
		this.signal = this.ending.signal;
		this.deadline = Date.now() + ms;
		this.timer = setTimeout(() => this.ending.abort(new Error(`The call was stopped after ${Math.round(ms / 1000)}s, the longest one may take`)), ms);
		this.timer.unref();
		if (caller?.aborted) this.cancel();
		else caller?.addEventListener("abort", this.cancel, { once: true });
	}

	readonly cancel = (): void => this.ending.abort(new Error("The call was cancelled"));

	close(): void {
		clearTimeout(this.timer);
		this.caller?.removeEventListener("abort", this.cancel);
	}
}

/** Limits for putting things back: the end of `limits` doesn't reach them, but starts a short time of their own. */
export function cleanupLimits({ signal, deadline }: CallLimits): CallLimits {
	const ending = new AbortController();
	let endsAt = deadline + CLEANUP_MS;
	const begin = () => {
		endsAt = Date.now() + CLEANUP_MS;
		setTimeout(() => ending.abort(new Error(`Cleaning up took longer than ${CLEANUP_MS / 1000}s`)), CLEANUP_MS).unref();
	};
	if (signal.aborted) begin();
	else signal.addEventListener("abort", begin, { once: true });
	return {
		signal: ending.signal,
		get deadline() {
			return endsAt;
		},
	};
}

/** `work`, or the signal's reason if that comes first. For what can't be told to stop. */
export function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
	return new Promise((resolve, reject) => {
		const abort = () => reject(signal.reason as Error);
		if (signal.aborted) abort();
		else signal.addEventListener("abort", abort, { once: true });
		work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
	});
}

/**
 * `limits`, ending no later than the `timeoutSeconds` a call was given and the room its tool has past the most one may
 * ask for. The plugin keeps that time too, but not for a call that never reaches it.
 */
export function withinOwnTime(limits: CallLimits, tool: ToolDefinition | undefined, args: unknown): CallLimits {
	const most = (tool?.inputSchema.properties as Record<string, { maximum?: number }> | undefined)?.timeoutSeconds?.maximum;
	const asked = (args as { timeoutSeconds?: unknown } | undefined)?.timeoutSeconds;
	if (typeof asked !== "number" || most === undefined || tool?.timeoutMs === undefined) return limits;
	return { signal: limits.signal, deadline: Math.min(limits.deadline, Date.now() + tool.timeoutMs - (most - asked) * 1000) };
}
