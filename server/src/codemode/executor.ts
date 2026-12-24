import { stripTypeScriptTypes } from "node:module";
import {
	getQuickJS,
	type QuickJSContext,
	type QuickJSDeferredPromise,
	type QuickJSHandle,
	type QuickJSRuntime,
	type QuickJSWASMModule,
} from "quickjs-emscripten";

export interface ExecutionOptions {
	timeoutMs: number;
	places: readonly string[];
	/** Optional raw Luau source (string or map of name -> source) exposed as frozen `globalThis.luau`. */
	luau?: string | Record<string, string>;
	/** Invokes an underlying Gizmo tool and returns JSON-serializable data or throws. `place` is what `gizmo.place()` was given. */
	invoke: (toolName: string, args: Record<string, unknown>, place?: string) => Promise<unknown>;
	/** Called to obtain a function that extends the execution deadline when inner tools report progress. */
	onResetDeadline?: (reset: () => void) => void;
}

export interface ExecutionResult {
	value: unknown;
	logs: string[];
	error?: string;
}

export interface CodeExecutor {
	execute(code: string, options: ExecutionOptions): Promise<ExecutionResult>;
}

const MEMORY_LIMIT = 64 * 1024 * 1024; // 64 MiB per isolate
const STACK_LIMIT = 1024 * 1024; // 1 MiB call stack
const MAX_LOG_CHARS = 4_000;

let quickJsPromise: Promise<QuickJSWASMModule> | undefined;

function loadQuickJs(): Promise<QuickJSWASMModule> {
	if (!quickJsPromise) quickJsPromise = getQuickJS();
	return quickJsPromise;
}

function wrapScript(code: string): string {
	return `async function __gizmo_main__() {\n${code}\n}\n__gizmo_main__();`;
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

const BOOTSTRAP_JS = `
globalThis.console = {
	log: (...args) => __gizmoLog("log", args),
	info: (...args) => __gizmoLog("info", args),
	warn: (...args) => __gizmoLog("warn", args),
	error: (...args) => __gizmoLog("error", args),
};

const __activeTimers = new Set();
let __nextTimerId = 1;
globalThis.setTimeout = (callback, delayMs, ...args) => {
	const id = __nextTimerId++;
	__activeTimers.add(id);
	__gizmoSleep(Number(delayMs) || 0)
		.then(() => {
			if (__activeTimers.delete(id)) return callback(...args);
		})
		.catch((err) => console.error("setTimeout callback failed: " + err));
	return id;
};
globalThis.clearTimeout = (id) => void __activeTimers.delete(id);

async function __gizmoInvoke(name, args, place) {
	const parsed = JSON.parse(await __gizmoCallRaw(name, JSON.stringify(args ?? {}), place ?? ""));
	if (parsed && parsed.__gizmoError) throw new Error(parsed.__gizmoError);
	return parsed;
}

const __options = (opts) => (opts && typeof opts === "object" ? opts : {});
const __builtins = {
	status: () => __gizmoInvoke("gizmo_status"),
	help: (asked, opts) =>
		__gizmoInvoke("gizmo_help", typeof asked === "object" && asked ? asked : { tool: asked, ...__options(opts) }),
	out: (id, opts) =>
		__gizmoInvoke("gizmo_out", typeof id === "object" && id ? id : { id: String(id ?? ""), ...__options(opts) }),
	places: () => __gizmoPlaces.slice(),
	place: (name) => __bind(String(name)),
};
__builtins.search = __builtins.help;

function __bind(place) {
	return new Proxy({}, {
		get(_target, prop) {
			if (typeof prop !== "string" || prop === "then") return undefined;
			if (Object.hasOwn(__builtins, prop)) return __builtins[prop];
			return (args) => __gizmoInvoke(prop, args, place);
		},
	});
}
globalThis.gizmo = __bind("");
`;

function formatLogArg(arg: unknown): string {
	if (typeof arg === "string") return arg;
	try {
		return JSON.stringify(arg);
	} catch {
		return String(arg);
	}
}

/**
 * One isolate, set up before it is needed and thrown away after one script. Setting it up costs more
 * than everything else Gizmo does for a call, so it happens between calls instead of during one.
 */
class Sandbox {
	private readonly runtime: QuickJSRuntime;
	private readonly vm: QuickJSContext;
	private readonly deferreds = new Set<QuickJSDeferredPromise>();
	private readonly sleepTimers = new Set<NodeJS.Timeout>();
	private readonly logs: string[] = [];
	private logChars = 0;
	private options: ExecutionOptions | undefined;
	private deadline = Number.POSITIVE_INFINITY;
	private deadlineTimer: NodeJS.Timeout | undefined;
	private rejectOnTimeout: ((err: Error) => void) | undefined;
	private timedOut = false;
	private disposed = false;

	constructor(quickJs: QuickJSWASMModule) {
		this.runtime = quickJs.newRuntime();
		this.runtime.setMemoryLimit(MEMORY_LIMIT);
		this.runtime.setMaxStackSize(STACK_LIMIT);
		this.runtime.setInterruptHandler(() => {
			if (Date.now() <= this.deadline) return false;
			this.timedOut = true;
			return true;
		});
		this.vm = this.runtime.newContext();
		this.defineHost("__gizmoLog", (level, args) => this.log(this.vm.getString(level), this.vm.dump(args) as unknown[]));
		this.defineHost("__gizmoCallRaw", (name, args, place) =>
			this.callTool(this.vm.getString(name), this.vm.getString(args), this.vm.getString(place)),
		);
		this.defineHost("__gizmoSleep", (delay) => this.sleep(this.vm.getNumber(delay)));
		this.vm.unwrapResult(this.vm.evalCode(BOOTSTRAP_JS, "gizmo-bootstrap.js")).dispose();
	}

	async run(code: string, options: ExecutionOptions): Promise<ExecutionResult> {
		const { vm, logs } = this;
		this.options = options;
		this.resetDeadline();
		options.onResetDeadline?.(() => this.resetDeadline());
		const fail = (error: string): ExecutionResult => ({
			value: undefined,
			logs,
			error: this.timedOut ? `Code execution timed out after ${options.timeoutMs}ms` : error,
		});

		try {
			this.setGlobal("__gizmoPlaces", JSON.stringify(options.places));
			if (options.luau !== undefined) this.setGlobal("luau", `Object.freeze(${JSON.stringify(options.luau)})`);

			// Raw JS first; Node's type stripper only runs when QuickJS rejects the syntax.
			const wrapped = wrapScript(code);
			let evaluated = vm.evalCode(wrapped, "gizmo-script.js");
			if (evaluated.error && !this.timedOut && formatQuickJsError(vm, evaluated.error).startsWith("SyntaxError:")) {
				const stripped = stripTsFallback(wrapped);
				if (stripped) {
					evaluated.error.dispose();
					evaluated = vm.evalCode(stripped, "gizmo-script.js");
				}
			}
			if (evaluated.error) {
				const message = formatQuickJsError(vm, evaluated.error);
				evaluated.error.dispose();
				return fail(message);
			}

			const finished = vm.resolvePromise(evaluated.value);
			evaluated.value.dispose();
			const timeout = new Promise<never>((_resolve, reject) => {
				this.rejectOnTimeout = reject;
			});
			this.pump();

			const settled = await Promise.race([finished, timeout]);
			if (settled.error) {
				const message = formatQuickJsError(vm, settled.error);
				settled.error.dispose();
				return fail(message);
			}
			const value = vm.dump(settled.value);
			settled.value.dispose();
			return { value, logs };
		} catch (err) {
			return fail(err instanceof Error ? err.message : String(err));
		}
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		clearTimeout(this.deadlineTimer);
		for (const timer of this.sleepTimers) clearTimeout(timer);
		for (const deferred of this.deferreds) {
			try {
				deferred.dispose();
			} catch {
				// already disposed
			}
		}
		this.vm.dispose();
		this.runtime.dispose();
	}

	private defineHost(name: string, run: (...args: QuickJSHandle[]) => QuickJSHandle | void): void {
		this.vm.newFunction(name, run).consume((handle) => this.vm.setProp(this.vm.global, name, handle));
	}

	private setGlobal(name: string, source: string): void {
		this.vm.unwrapResult(this.vm.evalCode(source)).consume((handle) => this.vm.setProp(this.vm.global, name, handle));
	}

	private resetDeadline(): void {
		if (this.disposed || !this.options) return;
		const { timeoutMs } = this.options;
		this.deadline = Date.now() + timeoutMs;
		clearTimeout(this.deadlineTimer);
		this.deadlineTimer = setTimeout(() => {
			this.timedOut = true;
			this.rejectOnTimeout?.(new Error("timed out"));
		}, timeoutMs);
	}

	private log(level: string, args: unknown[]): void {
		if (this.logChars >= MAX_LOG_CHARS) return;
		const line = (level === "log" || level === "info" ? "" : `[${level}] `) + args.map(formatLogArg).join(" ");
		const remaining = MAX_LOG_CHARS - this.logChars;
		const clipped = line.length > remaining ? `${line.slice(0, remaining)}…[truncated]` : line;
		this.logs.push(clipped);
		this.logChars += clipped.length;
	}

	private callTool(name: string, argsJson: string, place: string): QuickJSHandle {
		const args = JSON.parse(argsJson) as unknown;
		if (!args || typeof args !== "object" || Array.isArray(args)) {
			const given = Array.isArray(args) ? "an array" : `a ${typeof args}`;
			return this.settleWith(
				Promise.reject(
					new Error(
						`gizmo.${name}() takes a single options object, not ${given}. Example: await gizmo.run_luau({ code: luau }) — or call await gizmo.help("${name}") for its arguments.`,
					),
				),
			);
		}
		return this.settleWith(this.options!.invoke(name, args as Record<string, unknown>, place || undefined));
	}

	/** A promise in the sandbox that resolves with the JSON of `work`, or with its error for `__gizmoInvoke` to throw. */
	private settleWith(work: Promise<unknown>): QuickJSHandle {
		const deferred = this.vm.newPromise();
		this.deferreds.add(deferred);
		const finish = (reply: unknown) => {
			if (this.disposed) return;
			this.vm.newString(JSON.stringify(reply ?? null)).consume((handle) => deferred.resolve(handle));
			this.release(deferred);
		};
		work.then(finish, (err: unknown) => finish({ __gizmoError: err instanceof Error ? err.message : String(err) }));
		return deferred.handle;
	}

	private sleep(delayMs: number): QuickJSHandle {
		const deferred = this.vm.newPromise();
		this.deferreds.add(deferred);
		const timer = setTimeout(() => {
			this.sleepTimers.delete(timer);
			deferred.resolve(this.vm.undefined);
			this.release(deferred);
		}, delayMs);
		this.sleepTimers.add(timer);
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
		const sandbox = this.spare ?? new Sandbox(await loadQuickJs());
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
