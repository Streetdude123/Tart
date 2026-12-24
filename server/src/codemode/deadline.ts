import { RequestLimits, cleanupLimits, type CallLimits } from "../limits.js";

/** Room for a lower layer to say what went wrong before this one gives up; finding a lost bridge again takes the longest. */
const TOOL_GRACE_MS = 20_000;

/**
 * The one clock of an `execute` call. The script has a budget of its own time, spent while it computes
 * or sleeps. While a tool runs, that tool's limit counts instead, so no layer gives up on work another still allows.
 * The caller's own limits end it whatever the clock says.
 */
export class Deadline {
	/** For everything the script does, except in `finally`. */
	readonly limits: CallLimits;
	/** For what it does in `finally`. */
	readonly cleanup: CallLimits;
	private readonly ending = new AbortController();
	private at: number;
	private endedAt: number | undefined;
	private scriptLeft: number;
	private running = 0;
	private timer: NodeJS.Timeout | undefined;
	private wakesAt = Number.POSITIVE_INFINITY;

	constructor(private readonly budgetMs: number, private readonly caller: CallLimits = new RequestLimits()) {
		this.limits = { signal: this.ending.signal, deadline: caller.deadline };
		this.cleanup = cleanupLimits(this.limits);
		this.scriptLeft = budgetMs;
		this.at = Date.now() + budgetMs;
		if (caller.signal.aborted) this.callerEnded();
		else caller.signal.addEventListener("abort", this.callerEnded, { once: true });
		this.arm();
	}

	/** How long it has been over, even if synchronous code has kept the timer from saying so. Negative while it isn't. */
	get overrunMs(): number {
		return Date.now() - (this.endedAt ?? this.at);
	}

	/** Ends it now if its time has passed. The timer can't while code blocks, and what waited behind that code runs before the timer. */
	check(): void {
		if (this.overrunMs > 0) this.end(new Error(this.expiryReason));
	}

	/** Why it is over, or nothing while it isn't. */
	get reason(): string | undefined {
		this.check();
		return this.endedAt === undefined ? undefined : (this.limits.signal.reason as Error).message;
	}

	startTool(limitMs: number): { progress: () => void; end: () => void } {
		if (this.running === 0) this.scriptLeft = Math.max(0, this.at - Date.now());
		this.running += 1;
		const progress = () => this.moveTo(Math.max(this.at, Date.now() + limitMs + TOOL_GRACE_MS));
		progress();
		return {
			progress,
			end: () => {
				this.running -= 1;
				if (this.running === 0) this.moveTo(Date.now() + this.scriptLeft);
			},
		};
	}

	close(): void {
		clearTimeout(this.timer);
		this.caller.signal.removeEventListener("abort", this.callerEnded);
	}

	private get expiryReason(): string {
		return this.running > 0 ? "Code execution stopped: a tool gave no answer within its own limit" : `Code execution timed out after ${this.budgetMs}ms`;
	}

	private readonly callerEnded = (): void => this.end(this.caller.signal.reason as Error);

	private end(reason: Error): void {
		if (this.endedAt !== undefined) return;
		this.endedAt = Date.now();
		clearTimeout(this.timer);
		this.ending.abort(reason);
	}

	private moveTo(at: number): void {
		if (this.endedAt !== undefined) return;
		this.at = at;
		// Every tool call moves it later and back, so a timer that wakes too early is left to look again.
		if (at < this.wakesAt) this.arm();
	}

	private arm(): void {
		clearTimeout(this.timer);
		if (this.endedAt !== undefined) return;
		this.wakesAt = this.at;
		const wake = () => {
			this.check();
			this.arm();
		};
		this.timer = setTimeout(wake, Math.max(0, this.at - Date.now()) + 1);
	}
}
