import { stripTypeScriptTypes } from "node:module";
import {
	getQuickJS,
	type QuickJSContext,
	type QuickJSDeferredPromise,
	type QuickJSHandle,
	type QuickJSRuntime,
	type QuickJSWASMModule,
} from "quickjs-emscripten";
import { CLEANUP_MS, type CallLimits } from "../limits.js";
import { markCleanup } from "./cleanup.js";
import type { Deadline } from "./deadline.js";
import { printReturn } from "./render.js";
import { PACK_JS, unpack } from "./wire.js";

/** What a tool call hands the script. The kind is how the printer later knows a reply from data that looks like one. */
export interface InvokeResult {
	value: unknown;
	/** `snippet` is a reply whose `data` is run_luau's own {ok, value, logs}. */
	kind?: "reply" | "snippet";
}

export interface ExecutionOptions {
	/** The caller owns it, and moves it while tools run. */
	deadline: Deadline;
	/** Optional raw Luau source (string or map of name -> source) exposed as frozen `globalThis.luau`. */
	luau?: string | Record<string, string>;
	/** Invokes an underlying Gizmo tool and returns JSON-serializable data or throws. `place` is what `gizmo.place()` was given. */
	invoke: (toolName: string, args: Record<string, unknown>, limits: CallLimits, place?: string) => Promise<InvokeResult>;
}

export interface ExecutionResult {
	value: unknown;
	/** How long the value was on its way out of the sandbox. */
	chars: number;
	/** False when the script ended without a `return`. */
	returned: boolean;
	/** Indices of the images the returned value holds. */
	images: number[];
	logs: string[];
	error?: string;
}

export interface CodeExecutor {
	execute(code: string, options: ExecutionOptions): Promise<ExecutionResult>;
}

const MEMORY_LIMIT = 64 * 1024 * 1024; // 64 MiB per isolate
const STACK_LIMIT = 1024 * 1024; // 1 MiB call stack
/** What the console may take of memory. How much of it is shown is for the caller to say. */
const MAX_LOG_CHARS = 1_000_000;
const MAX_LOG_ARG_CHARS = 100_000;
/** What a script gets once its time is over to reach its `finally`: this much computing, and this many calls refused. */
const UNWIND_MS = 250;
const MAX_REFUSALS = 20;

let quickJsPromise: Promise<QuickJSWASMModule> | undefined;

function loadQuickJs(): Promise<QuickJSWASMModule> {
	if (!quickJsPromise) quickJsPromise = getQuickJS();
	return quickJsPromise;
}

function wrapScript(code: string): string {
	return `(async function (__nothing__, __cleanup__) {\n${code}\n;return __nothing__;\n})`;
}

/** Fallback TS type-stripper used only when QuickJS rejects a snippet with a SyntaxError. */
function stripTsFallback(wrapped: string): string | undefined {
	try {
		const stripped = stripTypeScriptTypes(wrapped, { mode: "strip" });
		return stripped !== wrapped ? stripped : undefined;
	} catch {
		return undefined;
	}
}

function renderLogArg(arg: unknown): string {
	if (typeof arg === "string") return arg;
	const { text, left, sections } = printReturn(arg, MAX_LOG_ARG_CHARS);
	return text + (left ? `\n…[${left}]` : "") + (sections ? `\n${sections}` : "");
}

/** Gives back the function that runs a script. Everything a script must not reach or imitate stays inside the closure. */
const BOOTSTRAP_JS = `
((callHost, logHost, sleepHost, cleanupHost) => {
"use strict";
const { parse, stringify } = JSON;
${PACK_JS}
const write = (level) => (...args) => logHost(level, stringify(pack(args, [])));
globalThis.console = { log: write("log"), info: write("info"), warn: write("warn"), error: write("error") };

const activeTimers = new Set();
let nextTimerId = 1;
globalThis.setTimeout = (callback, delayMs, ...args) => {
	const id = nextTimerId++;
	activeTimers.add(id);
	sleepHost(Number(delayMs) || 0)
		.then(() => {
			if (activeTimers.delete(id)) return callback(...args);
		})
		.catch((err) => console.error("setTimeout callback failed: " + err));
	return id;
};
globalThis.clearTimeout = (id) => void activeTimers.delete(id);

const { finally: finallyOf } = Promise.prototype;
Promise.prototype.finally = function (callback) {
	if (typeof callback !== "function") return finallyOf.call(this, callback);
	return finallyOf.call(this, async () => {
		cleanupHost(1);
		try {
			return await callback();
		} finally {
			cleanupHost(-1);
		}
	});
};

function encodeOptions(name, options) {
	const given = Array.isArray(options) ? "an array" : options === null ? "null" : typeof options === "object" ? "" : "a " + typeof options;
	if (given) {
		throw new TypeError("gizmo." + name + "() takes a single options object, not " + given + ". Example: await gizmo.run_luau({ code: luau }) — or call await gizmo.help('" + name + "') for its arguments.");
	}
	const refuse = (key, why) => {
		throw new TypeError("gizmo." + name + "() can't send " + (key ? stringify(key) : "its options") + ": " + why);
	};
	const parents = [];
	return stringify(options, function (key, value) {
		while (parents.length > 0 && parents[parents.length - 1] !== this) parents.pop();
		if (value instanceof Promise) refuse(key, "it is a promise, so await it first");
		if (typeof value === "function" || typeof value === "symbol" || typeof value === "bigint") refuse(key, "it is a " + typeof value);
		if (typeof value === "number" && !Number.isFinite(value)) refuse(key, "it is " + value);
		if (typeof value === "object" && value !== null) {
			if (parents.includes(value)) refuse(key, "it contains itself");
			parents.push(value);
		}
		return value;
	});
}

async function invoke(name, options = {}, place = "") {
	const { error, kind, value } = parse(await callHost(name, encodeOptions(name, options), place));
	if (error !== undefined) throw new Error(error);
	if (kind) {
		envelopes.set(value, "reply");
		if (kind === "snippet") envelopes.set(value.data, "snippet");
		for (const image of value.images ?? []) image[IMAGE] = image.index;
	}
	return value;
}

const optionsOf = (options) => (options && typeof options === "object" ? options : {});
const builtins = {
	status: () => invoke("gizmo_status"),
	help: (asked, options) => invoke("gizmo_help", typeof asked === "object" && asked ? asked : { tool: asked, ...optionsOf(options) }),
	out: (id, options) => invoke("gizmo_out", typeof id === "object" && id ? id : { id: String(id ?? ""), ...optionsOf(options) }),
	places: () => invoke("gizmo_places"),
	place: (name) => bind(String(name)),
};
builtins.search = builtins.help;

function bind(place) {
	const handle = new Proxy({}, {
		get(_target, prop) {
			if (typeof prop !== "string" || prop === "then") return undefined;
			if (Object.hasOwn(builtins, prop)) return builtins[prop];
			return (options) => invoke(prop, options, place);
		},
	});
	handles.add(handle);
	return handle;
}
globalThis.gizmo = bind("");

const NOTHING = Symbol("nothing");
return async (main) => {
	const result = await main(NOTHING, cleanupHost);
	if (result === NOTHING) return "";
	for (;;) {
		const waiting = [];
		const packed = pack(result, waiting);
		if (waiting.length === 0) return stringify(packed);
		// A call the script forgot to await is still one whose answer it returned.
		await Promise.all(waiting.map(async (promise) => settled.set(promise, await promise)));
	}
};
})`;

type Outcome = Awaited<ReturnType<QuickJSContext["resolvePromise"]>>;

/**
 * One isolate, set up before it is needed and thrown away after one script. Setting it up costs more
 * than everything else Gizmo does for a call, so it happens between calls instead of during one.
 */
class Sandbox {
	private readonly runtime: QuickJSRuntime;
	private readonly vm: QuickJSContext;
	/** What the script waits for: tool calls and sleeps. */
	private readonly deferreds = new Set<QuickJSDeferredPromise>();
	private readonly unanswered: QuickJSDeferredPromise[] = [];
	private readonly sleeps = new Map<NodeJS.Timeout, () => void>();
	private readonly logs: string[] = [];
	private logChars = 0;
	private unkept = { calls: 0, chars: 0 };
	private options: ExecutionOptions | undefined;
	private outcome: Outcome | undefined;
	private callsRunning = 0;
	private refusals = 0;
	/** How many `finally` blocks the script is in. */
	private cleaning = 0;
	private unwindingMs = 0;
	private enteredAt = 0;
	private wake: () => void = () => {};
	private readonly runMain: QuickJSHandle;
	private disposed = false;

	constructor(quickJs: QuickJSWASMModule) {
		this.runtime = quickJs.newRuntime();
		this.runtime.setMemoryLimit(MEMORY_LIMIT);
		this.runtime.setMaxStackSize(STACK_LIMIT);
		this.runtime.setInterruptHandler(() => this.shouldInterrupt());
		this.vm = this.runtime.newContext();
		// If the heap grows during a job, quickjs-emscripten 0.32 loses the job's context, makes another and never frees it, and disposing then aborts.
		this.runtime.newContext = () => this.vm;
		const hosts = [
			this.vm.newFunction("call", (name, args, place) => this.callTool(this.vm.getString(name), this.vm.getString(args), this.vm.getString(place))),
			this.vm.newFunction("log", (level, args) => this.log(this.vm.getString(level), unpack(this.vm.getString(args)).value as unknown[])),
			this.vm.newFunction("sleep", (delay) => this.sleep(this.vm.getNumber(delay))),
			this.vm.newFunction("cleanup", (change) => void (this.cleaning += this.vm.getNumber(change))),
		];
		const bootstrap = this.vm.unwrapResult(this.vm.evalCode(BOOTSTRAP_JS, "gizmo-bootstrap.js"));
		this.runMain = this.vm.unwrapResult(this.vm.callFunction(bootstrap, this.vm.undefined, ...hosts));
		for (const handle of [bootstrap, ...hosts]) handle.dispose();
	}

	async run(code: string, options: ExecutionOptions): Promise<ExecutionResult> {
		const { vm } = this;
		this.options = options;
		const { deadline } = options;
		const { limits, cleanup } = deadline;
		const fail = (error: string): ExecutionResult => ({
			value: undefined,
			returned: false,
			images: [],
			chars: 0,
			logs: this.keptLogs(),
			error: deadline.reason ?? error,
		});
		const wakeSleepers = () => {
			for (const wakeUp of [...this.sleeps.values()]) wakeUp();
			this.wake();
		};
		const giveUp = () => this.wake();
		limits.signal.addEventListener("abort", wakeSleepers);
		cleanup.signal.addEventListener("abort", giveUp);

		try {
			limits.signal.throwIfAborted();
			this.enteredAt = Date.now();
			if (options.luau !== undefined) this.setGlobal("luau", `Object.freeze(${JSON.stringify(options.luau)})`);

			const main = this.compile(code);
			if (typeof main === "string") return fail(main);
			const started = main.consume((handle) => vm.callFunction(this.runMain, vm.undefined, handle));
			if (started.error) {
				const message = formatQuickJsError(vm, started.error);
				started.error.dispose();
				return fail(message);
			}
			void vm.resolvePromise(started.value).then((outcome) => {
				this.outcome = outcome;
				this.wake();
			});
			started.value.dispose();
			let broken: string | undefined;
			try {
				this.pump();
			} catch (err) {
				broken = (err as Error).message;
			}

			await this.settled(broken !== undefined);
			if (broken !== undefined || this.outcome === undefined || limits.signal.aborted) return fail(broken ?? "");
			if (this.outcome.error) return fail(formatQuickJsError(vm, this.outcome.error));
			const packed = vm.getString(this.outcome.value);
			if (packed === "") return { value: undefined, returned: false, images: [], chars: 0, logs: this.keptLogs() };
			return { ...unpack(packed), returned: true, logs: this.keptLogs() };
		} catch (err) {
			return fail(err instanceof Error ? err.message : String(err));
		} finally {
			limits.signal.removeEventListener("abort", wakeSleepers);
			cleanup.signal.removeEventListener("abort", giveUp);
			deadline.close();
		}
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		for (const timer of this.sleeps.keys()) clearTimeout(timer);
		for (const deferred of [...this.deferreds, ...this.unanswered]) {
			try {
				deferred.dispose();
			} catch {
				// already disposed
			}
		}
		if (this.outcome) (this.outcome.error ?? this.outcome.value).dispose();
		this.runMain.dispose();
		this.vm.dispose();
		this.runtime.dispose();
	}

	/**
	 * Waits for the script and every call it made, awaited or not, so nothing of it is left running once its result is
	 * out. Once time is over it only waits for what the script still does to clean up.
	 */
	private async settled(broken: boolean): Promise<void> {
		const { limits, cleanup } = this.options!.deadline;
		while (!cleanup.signal.aborted) {
			const scriptDone = broken || this.outcome !== undefined || (limits.signal.aborted && this.deferreds.size === 0);
			if (scriptDone && this.callsRunning === 0) return;
			await new Promise<void>((resolve) => {
				this.wake = resolve;
			});
		}
	}

	/** The script as a function, or what is wrong with it. */
	private compile(code: string): QuickJSHandle | string {
		let problem: string | undefined;
		// The marked script comes first. If marking broke it, it still runs, only without cleanup after a cancel.
		for (const source of new Set([markCleanup(code), code])) {
			// Raw JS first; Node's type stripper only runs when QuickJS rejects the syntax.
			const wrapped = wrapScript(source);
			for (const attempt of [() => wrapped, () => stripTsFallback(wrapped)]) {
				const script = attempt();
				if (script === undefined) continue;
				const evaluated = this.vm.evalCode(script, "gizmo-script.js");
				if (!evaluated.error) return evaluated.value;
				const message = formatQuickJsError(this.vm, evaluated.error);
				evaluated.error.dispose();
				if (!message.startsWith("SyntaxError:")) return message;
				problem ??= message;
			}
		}
		return problem!;
	}

	/** Over time, code gets a moment to reach its `finally`, and there as long as the cleanup may take. */
	private shouldInterrupt(): boolean {
		const overMs = this.options?.deadline.overrunMs ?? -1;
		if (overMs <= 0) return false;
		if (this.cleaning > 0) return overMs > CLEANUP_MS;
		return this.unwindingMs + Math.min(overMs, Date.now() - this.enteredAt) > UNWIND_MS;
	}

	private setGlobal(name: string, source: string): void {
		this.vm.unwrapResult(this.vm.evalCode(source)).consume((handle) => this.vm.setProp(this.vm.global, name, handle));
	}

	private log(level: string, args: unknown[]): void {
		const line = (level === "log" || level === "info" ? "" : `[${level}] `) + args.map(renderLogArg).join(" ");
		if (this.unkept.calls > 0 || this.logChars + line.length > MAX_LOG_CHARS) {
			this.unkept.calls += 1;
			this.unkept.chars += line.length;
			return;
		}
		this.logs.push(line);
		this.logChars += line.length;
	}

	private keptLogs(): string[] {
		const { calls, chars } = this.unkept;
		return calls === 0 ? this.logs : [...this.logs, `…[${calls} more console calls with ${chars} characters were not kept]`];
	}

	/** A promise in the sandbox that resolves with the reply as JSON, or with `{error}` for its `invoke` to throw. */
	private callTool(name: string, argsJson: string, place: string): QuickJSHandle {
		const { deadline, invoke } = this.options!;
		const limits = this.cleaning > 0 ? deadline.cleanup : deadline.limits;
		const deferred = this.vm.newPromise();
		if (limits.signal.aborted && ++this.refusals > MAX_REFUSALS) {
			// It keeps asking, so it isn't on its way out. Without an answer it stops here.
			this.unanswered.push(deferred);
			return deferred.handle;
		}
		this.deferreds.add(deferred);
		this.callsRunning += 1;
		const finish = (reply: InvokeResult | { error: string }) => {
			this.callsRunning -= 1;
			if (!this.disposed) {
				this.vm.newString(JSON.stringify(reply)).consume((handle) => deferred.resolve(handle));
				this.release(deferred);
			}
			this.wake();
		};
		const work = limits.signal.aborted
			? Promise.reject(limits.signal.reason as Error)
			: invoke(name, JSON.parse(argsJson) as Record<string, unknown>, limits, place || undefined);
		work.then(finish, (err: unknown) => finish({ error: err instanceof Error ? err.message : String(err) }));
		return deferred.handle;
	}

	private sleep(delayMs: number): QuickJSHandle {
		const { limits, cleanup } = this.options!.deadline;
		const { signal } = this.cleaning > 0 ? cleanup : limits;
		// Thrown where the script went to sleep, so it unwinds from there.
		signal.throwIfAborted();
		const deferred = this.vm.newPromise();
		this.deferreds.add(deferred);
		const wakeUp = () => {
			clearTimeout(timer);
			this.sleeps.delete(timer);
			deferred.resolve(this.vm.undefined);
			this.release(deferred);
			this.wake();
		};
		const timer = setTimeout(wakeUp, delayMs);
		// Woken early when time is over: whatever the script does next then tells it so. Cleanup sleeps on.
		this.sleeps.set(timer, signal === limits.signal ? wakeUp : () => {});
		return deferred.handle;
	}

	private release(deferred: QuickJSDeferredPromise): void {
		this.deferreds.delete(deferred);
		try {
			this.pump();
		} catch {
			// the script's own promise carries the rejection
		}
	}

	private pump(): void {
		this.enteredAt = Date.now();
		try {
			this.runJobs();
		} finally {
			const { deadline } = this.options!;
			if (this.cleaning === 0) this.unwindingMs += Math.max(0, Math.min(deadline.overrunMs, Date.now() - this.enteredAt));
			deadline.check();
		}
	}

	private runJobs(): void {
		while (!this.disposed && this.runtime.hasPendingJob()) {
			const job = this.runtime.executePendingJobs(1);
			if (!job.error) continue;
			const err = this.vm.dump(job.error) as unknown;
			job.error.dispose();
			throw new Error(typeof err === "object" && err && "message" in err ? String(err.message) : String(err));
		}
	}
}

export class QuickJsExecutor implements CodeExecutor {
	private spare: Sandbox | undefined;

	/** Readies the next isolate once the event loop is free, so it never delays a reply. */
	prepare(): void {
		setImmediate(() => {
			void loadQuickJs().then((quickJs) => {
				this.spare ??= new Sandbox(quickJs);
			});
		});
	}

	async execute(code: string, options: ExecutionOptions): Promise<ExecutionResult> {
		// Awaited first: a spare that turned up during the wait would otherwise be dropped undisposed.
		const quickJs = await loadQuickJs();
		const sandbox = this.spare ?? new Sandbox(quickJs);
		this.spare = undefined;
		try {
			return await sandbox.run(code, options);
		} finally {
			setImmediate(() => sandbox.dispose());
			this.prepare();
		}
	}
}

function formatQuickJsError(vm: QuickJSContext, errorHandle: Parameters<QuickJSContext["dump"]>[0]): string {
	const dumped = vm.dump(errorHandle);
	if (typeof dumped === "object" && dumped !== null) {
		const record = dumped as { name?: unknown; message?: unknown; stack?: unknown };
		const name = typeof record.name === "string" ? record.name : "Error";
		const message = typeof record.message === "string" ? record.message : JSON.stringify(dumped);
		return `${name}: ${message}`;
	}
	return String(dumped);
}
