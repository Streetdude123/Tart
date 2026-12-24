import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import { config } from "../config.js";
import { findWindows, windowsIn, type OpenWindow, type Windows } from "../bridge/windows.js";
import type { ToolService } from "../mcp.js";
import type { ProgressUpdate } from "../bridge/session.js";
import { RequestLimits, untilAborted, type CallLimits } from "../limits.js";
import { withoutServerParams } from "../query.js";
import { Deadline } from "./deadline.js";
import { QuickJsExecutor, type CodeExecutor, type InvokeResult } from "./executor.js";
import { findClosestToolName, withErrorHint } from "./error-hints.js";
import { LuauHistory, type LuauEdit, type LuauPayload } from "./luau-history.js";
import { isPluginTool, limitOf, pluginTools } from "./plugin-tools.js";
import { printReturn, renderReturn } from "./render.js";
import { Envelope } from "./wire.js";
import { baseNameOf, buildDeclaration, findArgumentProblem, parseCatalog, searchCatalog, signatureOf, type Catalog } from "./schema-to-ts.js";
import {
	DEFAULT_MAX_RETURN_CHARS,
	MAX_ALLOWED_RETURN_CHARS,
	SpillStore,
	defaultSpillStore,
} from "../spill.js";

const REVISION_NOTICE_RE = /^\[the place changed — now at revision \d+; earlier reads may be stale\]$/;

const USAGE = `Drives Roblox Studio from async JS. Do a whole job in ONE call (check, change, playtest, verify, clean up in \`finally\`) and \`return\` only the answer. Luau goes in \`luau\`, never in JS strings; one-off Luau needs no types, comments or indentation. Before building a scene or model, read gizmo.help("build").

`;
const HYBRID_USAGE = "For two or more steps; direct tools suit one. ";

const HYBRID_DIRECT_TOOLS = new Set(["run_luau", "query", "playtest"]);
/** Served by the Gizmo server itself, so they are listed even while no Studio is connected. */
const SERVER_TOOLS = new Set(["gizmo_status", "define", "libs"]);
const ANSWERS_AS_DATA = new Set(["run_luau", "query"]);

/** Replies shown when a script forgets to return, each cut to an equal share. */
const MAX_UNRETURNED = 10;
const MIN_UNRETURNED_CHARS = 256;
const MAX_CONSOLE_CHARS = 4_000;

/** Session.call's answer when the window was already gone, so the call never left and can be sent again. */
const NOT_SENT_RE = /^session for .* is closed$/;
const RESEND_MS = 250;
class NotSentError extends Error {}

function throwIfNotSent(result: CallToolResult): void {
	const [block] = result.content ?? [];
	if (result.isError && block?.type === "text" && NOT_SENT_RE.test(block.text)) throw new NotSentError(block.text);
}

interface CollectedImage {
	type: "image";
	data: string;
	mimeType: string;
}

export interface CodeModeOptions {
	executor?: CodeExecutor;
	disabledTools?: ReadonlySet<string>;
	timeoutMs?: number;
	/** When true, exposes core direct MCP tools alongside `execute` so the model can pick per task. */
	hybrid?: boolean;
	/** Optional spill store for testing; defaults to `defaultSpillStore`. */
	spillStore?: SpillStore;
}

interface Live extends Catalog {
	windows: Windows;
}

/** A window to call, with the tools it has under their bare names. */
interface Target {
	window: OpenWindow;
	toolNamed(base: string): Tool | undefined;
}

function unknownTool(base: string, known: readonly string[]): Error {
	const suggestion = findClosestToolName(base, known);
	const didYouMean = suggestion ? ` Did you mean gizmo.${suggestion}(...)?` : "";
	return new Error(`Unknown Gizmo tool "${base}".${didYouMean} Available: ${known.join(", ")}.`);
}

type Ask = (handle: string) => string;

function handlesOf(windows: readonly OpenWindow[]): string {
	return windows.map((window) => window.handle).join(", ");
}

/** A bridge from before windows were listed names them only in its tools' prefixes, and takes only those names. */
function windowsFromNames({ baseTools, places }: Catalog): Windows {
	const names = places.length > 0 ? places : baseTools.some((tool) => !SERVER_TOOLS.has(tool.name)) ? [""] : [];
	return { open: names.map((name) => ({ handle: name, name, placeId: name, prefix: name })), returning: [], settlesAt: 0 };
}

/** An answer the script never handled, in the form it would have had if returned. */
function asReturned({ kind, value }: InvokeResult): unknown {
	if (!kind) return value;
	const fields = value as Record<string, unknown>;
	return new Envelope("reply", kind === "snippet" ? { ...fields, data: new Envelope("snippet", fields.data as Record<string, unknown>) } : fields);
}

function errorResult(text: string): CallToolResult {
	return { content: [{ type: "text", text }], isError: true };
}

function parseEdits(raw: unknown): LuauEdit[] | undefined {
	if (!Array.isArray(raw) || raw.length === 0) return undefined;
	const valid = raw.every((edit) => typeof edit?.old === "string" && edit.old.length > 0 && typeof edit.new === "string");
	return valid ? raw : undefined;
}

function tryParseJson(text: string): unknown {
	const trimmed = text.trim();
	if (trimmed.length === 0) return undefined;
	const first = trimmed[0];
	if (first !== "{" && first !== "[") return undefined;
	try {
		return JSON.parse(trimmed);
	} catch {
		return undefined;
	}
}

const EXECUTE_SCHEMA: Tool["inputSchema"] = {
	type: "object",
	properties: {
		code: { type: "string", description: "Async JS body. Omit to just run a `luau` string." },
		luau: {
			description: "Luau source, or {name: source}. `code` reads it as `luau`.",
			oneOf: [{ type: "string" }, { type: "object", additionalProperties: { type: "string" } }],
		},
		edits: {
			type: "array",
			description: "Patches to `luau` you sent before, which then reruns. Each `old` must be unique.",
			items: { type: "object", properties: { old: { type: "string" }, new: { type: "string" } }, required: ["old", "new"] },
		},
		maxReturnChars: { type: "integer", description: `Default ${DEFAULT_MAX_RETURN_CHARS}, max ${MAX_ALLOWED_RETURN_CHARS}.` },
	},
};

function withPlace(tool: Tool): Tool {
	return { ...tool, inputSchema: { ...tool.inputSchema, properties: { ...tool.inputSchema.properties, place: { type: "string" } } } };
}

/** Everything an MCP client loads. Fixed for the life of the process: see plugin-tools.ts. */
function metaTools(hybrid: boolean, disabled: ReadonlySet<string>): Tool[] {
	const execute: Tool = {
		name: "execute",
		description: (hybrid ? HYBRID_USAGE : "") + USAGE + buildDeclaration((tool) => disabled.has(tool)),
		inputSchema: EXECUTE_SCHEMA,
		annotations: { title: "Execute Gizmo code", openWorldHint: false },
		_meta: { "anthropic/alwaysLoad": true },
	};
	if (!hybrid) return [execute];
	const direct = pluginTools.filter((tool) => HYBRID_DIRECT_TOOLS.has(tool.name) && !disabled.has(tool.name));
	return [execute, ...direct.map(withPlace)];
}

export function codeModeService(inner: ToolService, options: CodeModeOptions = {}): ToolService {
	const disabled = options.disabledTools ?? config.disabledTools;
	const timeoutMs = options.timeoutMs ?? config.codeTimeoutMs;
	const hybrid = options.hybrid ?? config.mode === "hybrid";
	const history = new LuauHistory();
	const spill = options.spillStore ?? defaultSpillStore;
	let executor = options.executor;
	if (!executor) {
		const quickJs = new QuickJsExecutor();
		quickJs.prepare();
		executor = quickJs;
	}

	const listed = metaTools(hybrid, disabled);
	let live: Promise<Live> | undefined;
	const wakers = new Set<() => void>();

	inner.onChanged(() => {
		live = undefined;
		for (const wake of [...wakers]) wake();
	});

	const fetchLive = async (): Promise<Live> => {
		const list = () => Promise.resolve(inner.list());
		// Listing changes nothing, so losing the bridge halfway through is no reason to fail the script.
		const tools = await list().catch(list);
		const catalog = parseCatalog(tools.filter((tool) => !disabled.has(baseNameOf(tool.name))));
		return { ...catalog, windows: windowsIn(tools) ?? windowsFromNames(catalog) };
	};
	const readLive = (): Promise<Live> => {
		if (live) return live;
		const next = fetchLive();
		live = next;
		next.catch(() => {
			if (live === next) live = undefined;
		});
		return next;
	};

	const changed = (withinMs: number, signal: AbortSignal) =>
		new Promise<void>((resolve) => {
			const wake = () => {
				clearTimeout(timer);
				signal.removeEventListener("abort", wake);
				wakers.delete(wake);
				resolve();
			};
			const timer = setTimeout(wake, withinMs);
			wakers.add(wake);
			signal.addEventListener("abort", wake);
		});

	/** The window a call means. Waits only while one it could mean is known to be reconnecting, so a drop never sends a call to another window. */
	const findTarget = async (asked: string | undefined, hint: Ask, limits: CallLimits): Promise<Target> => {
		for (;;) {
			limits.signal.throwIfAborted();
			const current = await readLive();
			const { open, returning, settlesAt } = current.windows;
			const back = returning.filter(({ until }) => until > Date.now());
			const matches = asked === undefined ? [...open, ...back] : findWindows<OpenWindow>([...open, ...back], asked);
			const awaited = back.filter((window) => matches.includes(window));
			const until = matches.length === 0 ? settlesAt : Math.min(...awaited.map((window) => window.until));
			const waitMs = Math.min(until, limits.deadline) - Date.now();
			if (Number.isFinite(until) && waitMs > 0) {
				await changed(waitMs, limits.signal);
				continue;
			}

			const [window, ...others] = matches;
			if (window && others.length === 0) {
				const toolNamed = (base: string) => current.byName.get(window.prefix ? `${window.prefix}__${base}` : base);
				return { window, toolNamed };
			}
			if (window) throw new Error(`Several places are open: ${handlesOf(matches)}. Use ${hint(window.handle)}.`);
			if (open.length > 0) throw new Error(`No open place "${asked}". Open: ${handlesOf(open)}.`);
			throw new Error(
				"No Roblox Studio place is connected. Ask the user to open the place in Studio and press Connect in the Gizmo panel (Plugins tab), then repeat this call. gizmo.status() shows what the server sees.",
			);
		}
	};

	/** Knows the tool, or throws what the agent can do about it. */
	const resolveTool = ({ toolNamed }: Target, base: string, current: Live): Tool => {
		const tool = toolNamed(base);
		if (tool) return tool;
		if (isPluginTool(base)) throw new Error(`The Gizmo plugin in this Studio is too old to have ${base}. Ask the user to update it from the Gizmo panel, then repeat this call.`);

		throw unknownTool(base, current.baseTools.map((candidate) => candidate.name));
	};

	/** What a script's value prints as within `limit`, with the rest kept for `gizmo.out`. */
	const show = (value: unknown, limit: number, chars: () => number): string => {
		const printed = printReturn(value, limit);
		const marker = printed.left === undefined ? "" : spill.marker(printed, () => renderReturn(value), chars());
		const sections = printed.sections && `\n${spill.cap(printed.sections, Math.max(limit / 2, limit - printed.text.length))}`;
		return printed.text + marker + sections;
	};

	/** Calls the window meant, and looks for it again if it turns out to have just gone. */
	const reach = async <T>(asked: string | undefined, hint: Ask, limits: CallLimits, call: (target: Target) => Promise<T>): Promise<T> => {
		for (;;) {
			try {
				return await call(await findTarget(asked, hint, limits));
			} catch (err) {
				if (!(err instanceof NotSentError)) throw err;
				await changed(RESEND_MS, limits.signal);
			}
		}
	};

	const nameIn = ({ window }: Target, base: string) => (window.handle ? `${window.handle}__${base}` : base);

	const runExecute = async (
		code: string,
		luau: LuauPayload | undefined,
		maxReturnChars: number,
		limits: CallLimits,
		onProgress?: (update: ProgressUpdate) => void,
	): Promise<CallToolResult> => {
		const collectedImages: CollectedImage[] = [];
		const given: { tool: string; reply: InvokeResult }[] = [];
		const deadline = new Deadline(timeoutMs, limits);
		let latestRevisionNotice: string | undefined;

		const route = async (base: string, args: Record<string, unknown>, limits: CallLimits, place?: string): Promise<InvokeResult> => {
			if (base === "gizmo_help") {
				const current = await readLive();
				const shown = current.windows.open.length > 0 ? current.baseTools : [...current.baseTools, ...pluginTools.filter((tool) => !disabled.has(tool.name))];
				const asked = typeof args.tool === "string" ? args.tool : typeof args.query === "string" ? args.query : undefined;
				return { kind: "reply", value: { text: searchCatalog(shown, asked, args.full === true) } };
			}
			if (base === "gizmo_out") {
				const read = spill.read(typeof args.id === "string" ? args.id : "", {
					offset: typeof args.offset === "number" ? args.offset : undefined,
					limit: typeof args.limit === "number" ? args.limit : undefined,
					grep: typeof args.grep === "string" ? args.grep : undefined,
				});
				if (!read.ok) throw new Error(read.text);
				return { kind: "reply", value: { text: read.text } };
			}
			if (base === "gizmo_places") return { value: (await readLive()).windows.open.map((window) => window.handle) };
			if (disabled.has(base)) throw new Error(`Tool "${base}" is disabled.`);
			if (base === "gizmo_status") return callTool(base, base, args, limits);

			// Said before looking for a window: no plugin, however new, names a tool almost like one of these.
			const known = pluginTools.map((tool) => tool.name);
			if (!isPluginTool(base) && !SERVER_TOOLS.has(base) && findClosestToolName(base, known)) throw unknownTool(base, known);

			const asked = place ?? (SERVER_TOOLS.has(base) && typeof args.place === "string" ? args.place : undefined);
			return reach(asked, (handle) => `gizmo.place("${handle}").${base}(...)`, limits, async (target) => {
				if (SERVER_TOOLS.has(base)) return callTool(base, base, { ...args, place: target.window.handle }, limits);

				const tool = resolveTool(target, base, await readLive());
				const problem = findArgumentProblem(tool, withoutServerParams(args));
				const signature = signatureOf({ ...tool, name: base });
				if (problem) throw new Error(`gizmo.${base} ${problem}. Use ${signature}`);
				// JSON by default, so the script can filter and count before it returns.
				const asData = ANSWERS_AS_DATA.has(base) && args.format === undefined;
				return callTool(nameIn(target, base), base, asData ? { ...args, format: "json" } : args, limits, signature);
			});
		};

		const callTool = async (name: string, base: string, args: Record<string, unknown>, limits: CallLimits, signature?: string): Promise<InvokeResult> => {
			limits.signal.throwIfAborted();
			const running = deadline.startTool(limitOf(base));
			const forwardProgress = (update: ProgressUpdate) => {
				running.progress();
				onProgress?.({ ...update, message: update.message ? `[${base}] ${update.message}` : `[${base}]` });
			};
			let result: CallToolResult;
			try {
				// Told to stop, a tool may still clean up, so it gets as long as the script does for that.
				result = await untilAborted(inner.call(name, args, forwardProgress, limits), deadline.cleanup.signal);
			} finally {
				running.end();
			}

			throwIfNotSent(result);

			const textParts: string[] = [];
			const images: { type: "image"; data: string; mimeType: string }[] = [];
			for (const block of result.content ?? []) {
				if (block.type === "image") images.push(block);
				else if (block.type === "text" && REVISION_NOTICE_RE.test(block.text)) latestRevisionNotice = block.text;
				else if (block.type === "text") textParts.push(block.text);
			}
			const text = textParts.join("\n");
			if (result.isError) throw new Error(withErrorHint(text || `${base} failed`, { toolName: base, signature }));

			// Structured data replaces the text that repeats it. Text that was asked for stays text, even if it would parse.
			const data = result.structuredContent ?? (args.format === "text" ? undefined : tryParseJson(text));
			const reply: Record<string, unknown> = data !== undefined ? { data } : { text };
			if (images.length > 0) {
				reply.images = images.map((image) => ({
					index: collectedImages.push(image) - 1,
					mimeType: image.mimeType,
					bytes: Math.floor((image.data.length * 3) / 4),
				}));
			}
			return { kind: base === "run_luau" && result.structuredContent ? "snippet" : "reply", value: reply };
		};

		/** Every answer under its own name, so a script that forgot to return costs no second turn and no clean-up step passes for the result. */
		const renderUnreturned = (): string => {
			if (given.length === 0) return "(finished without a `return`)";
			const shown = given.slice(-MAX_UNRETURNED);
			const share = Math.max(MIN_UNRETURNED_CHARS, Math.floor(maxReturnChars / shown.length));
			const answers = shown.map(({ tool, reply }) => {
				const images = (reply.value as { images?: unknown[] } | null)?.images?.length ?? 0;
				const unseen = images > 0 ? `\n(${images} image${images > 1 ? "s" : ""} not shown: return the reply to see ${images > 1 ? "them" : "it"})` : "";
				return `${tool}: ${show(asReturned(reply), share, () => JSON.stringify(reply.value).length)}${unseen}`;
			});
			const skipped = given.length > shown.length ? `, last ${shown.length} of ${given.length} calls` : "";
			return [`(no \`return\`; what each call gave${skipped})`, ...answers].join("\n");
		};

		const execResult = await executor.execute(code, {
			deadline,
			luau,
			invoke: async (base, args, limits, place) => {
				const reply = await route(base, args, limits, place);
				given.push({ tool: base.replace(/^gizmo_/, ""), reply });
				return reply;
			},
		});

		const sections: string[] = [];
		if (execResult.logs.length > 0) sections.push(`[console]\n${spill.cap(execResult.logs.join("\n"), MAX_CONSOLE_CHARS)}`);

		if (execResult.error) {
			sections.push(withErrorHint(execResult.error, { code, tools: pluginTools.map((tool) => tool.name) }));
			if (latestRevisionNotice) sections.push(latestRevisionNotice);
			// Images from a failed run are never attached: they'd cost vision tokens for nothing.
			return errorResult(spill.cap(sections.join("\n\n"), maxReturnChars));
		}

		if (execResult.returned) sections.push(show(execResult.value, maxReturnChars, () => execResult.chars));
		else if (sections.length === 0) sections.push(renderUnreturned());
		if (latestRevisionNotice) sections.push(latestRevisionNotice);
		const images = execResult.images.map((index) => collectedImages[index]!);
		return { content: [{ type: "text", text: sections.join("\n\n") }, ...images] };
	};

	return {
		list: () => listed,
		call: async (name, args, onProgress, limits = new RequestLimits()): Promise<CallToolResult> => {
			if (name === "execute") {
				const rawLuau = args.luau;
				let luau: LuauPayload | undefined;
				if (rawLuau !== undefined) {
					if (typeof rawLuau === "string") {
						luau = rawLuau;
					} else if (typeof rawLuau === "object" && rawLuau !== null && !Array.isArray(rawLuau)) {
						const map: Record<string, string> = {};
						for (const [k, v] of Object.entries(rawLuau as Record<string, unknown>)) {
							if (typeof v !== "string") {
								return errorResult(`luau.${k} must be a string.`);
							}
							map[k] = v;
						}
						luau = map;
					} else {
						return errorResult("`luau` must be a string or Record<string, string>.");
					}
				}

				let code = typeof args.code === "string" ? args.code : "";
				if (args.edits !== undefined) {
					const edits = parseEdits(args.edits);
					if (!edits || luau !== undefined) {
						const problem = edits ? "Pass `edits` or `luau`, not both." : "`edits` must be a non-empty array of {old, new} strings.";
						return errorResult(problem);
					}
					const outcome = history.edit(edits);
					if (!outcome.ok) return errorResult(outcome.error);
					luau = outcome.sent.luau;
					if (code.trim().length === 0) code = outcome.sent.code;
				}
				if (code.trim().length === 0) {
					if (typeof luau === "string" && luau.trim().length > 0) {
						code = "return await gizmo.run_luau({ code: luau });";
					} else if (luau && typeof luau === "object") {
						const keys = Object.keys(luau);
						const first = keys[0] ?? "script";
						return {
							content: [
								{
									type: "text",
									text: `When \`luau\` is an object map (keys: ${keys.join(", ") || "none"}), also pass \`code\` (e.g. \`return await gizmo.run_luau({ code: luau.${first} });\`). Only a plain string \`luau\` runs automatically without \`code\`.`,
								},
							],
							isError: true,
						};
					} else {
						return errorResult("`code` must be a non-empty string (or pass a non-empty string in `luau`).");
					}
				}

				if (luau !== undefined) history.record({ luau, code });

				const maxReturnChars =
					typeof args.maxReturnChars === "number" && Number.isFinite(args.maxReturnChars)
						? Math.max(256, Math.min(Math.floor(args.maxReturnChars), MAX_ALLOWED_RETURN_CHARS))
						: DEFAULT_MAX_RETURN_CHARS;

				return runExecute(code, luau, maxReturnChars, limits, onProgress);
			}
			if (hybrid && HYBRID_DIRECT_TOOLS.has(name) && !disabled.has(name)) {
				try {
					const { place, ...own } = args;
					return await reach(typeof place === "string" ? place : undefined, (handle) => `place: "${handle}"`, limits, async (target) => {
						resolveTool(target, name, await readLive());
						const result = await inner.call(nameIn(target, name), own, onProgress, limits);
						throwIfNotSent(result);
						return result;
					});
				} catch (err) {
					return errorResult((err as Error).message);
				}
			}
			return errorResult(`Unknown tool "${name}". Use "execute" (with gizmo.${name} or gizmo.help()).`);
		},
		// The list never changes, so there is never anything to tell a client.
		onChanged: () => {},
		offChanged: () => {},
	};
}
