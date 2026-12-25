import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import { config } from "../config.js";
import { NO_PLACE, findWindows, windowsIn, type OpenWindow, type Windows } from "../bridge/windows.js";
import type { ToolService } from "../mcp.js";
import { hintOnce } from "../bridge/game-errors.js";
import type { ProgressUpdate } from "../bridge/session.js";
import { RequestLimits, untilAborted, type CallLimits } from "../limits.js";
import { withoutServerParams } from "../query.js";
import { errorResult } from "../results.js";
import { Deadline } from "./deadline.js";
import { QuickJsExecutor, type CodeExecutor, type InvokeResult, type Returned } from "./executor.js";
import { findClosestToolName, withErrorHint } from "./error-hints.js";
import { LuauHistory, type LuauEdit, type LuauPayload } from "./luau-history.js";
import { luauFiles } from "../luau-files.js";
import { isPluginTool, limitOf, pluginTools } from "./plugin-tools.js";
import { printReturn, renderReturn } from "./render.js";
import { asReply } from "./wire.js";
import { baseNameOf, buildDeclaration, findArgumentProblem, omittedFrom, parseCatalog, searchCatalog, signatureOf, type Catalog } from "./schema-to-ts.js";
import {
	DEFAULT_MAX_RETURN_CHARS,
	MAX_ALLOWED_RETURN_CHARS,
	SpillStore,
	defaultSpillStore,
} from "../spill.js";


const USAGE = `Drives Roblox Studio from async JS. Do a whole job in ONE call (check, change, playtest, verify, clean up in \`finally\`) and \`return\` only the answer. Luau goes in \`luau\`, never in JS strings; one-off Luau needs no types, comments or indentation. Before building a scene or model, read tart.help("build").

`;
const HYBRID_USAGE = "For two or more steps; direct tools suit one. ";

const HYBRID_DIRECT_TOOLS = new Set(["run_luau", "query", "playtest"]);
/** Served by the Tart server itself, so they are listed even while no Studio is connected. */
export const SERVER_TOOLS = new Set(["tart_status", "define", "libs", "open", "close"]);
const answersAsData = (base: string, args: Record<string, unknown>) => base === "run_luau" || base === "query" || (base === "playtest" && args.action === "run");

/** Replies shown when a script forgets to return, each cut to an equal share. */
const MAX_UNRETURNED = 10;
const MIN_UNRETURNED_CHARS = 256;
const MAX_CONSOLE_CHARS = 4_000;
/** Enough to go on from, for a script that fails after some of its calls. */
const MAX_BEFORE_ERROR_CHARS = 3_000;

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
	const didYouMean = suggestion ? ` Did you mean tart.${suggestion}(...)?` : "";
	return new Error(`Unknown Tart tool "${base}".${didYouMean} Available: ${known.join(", ")}.`);
}

type Ask = (handle: string) => string;

const NO_WINDOWS: Windows = { open: [], returning: [], settlesAt: 0 };

function handlesOf(windows: readonly OpenWindow[]): string {
	return windows.map((window) => window.handle).join(", ");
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
			description: "Luau, `@file.luau` or {name: Luau}. `code` reads it as `luau`.",
			oneOf: [{ type: "string" }, { type: "object", additionalProperties: { type: "string" } }],
		},
		edits: {
			type: "array",
			description: "Patches to `luau` you sent before, which then reruns. Each `old` must be unique.",
			items: { type: "object", properties: { old: { type: "string" }, new: { type: "string" } }, required: ["old", "new"] },
		},
	},
};

function withPlace(tool: Tool): Tool {
	const omitted = omittedFrom(tool.name);
	const listed = Object.entries(tool.inputSchema.properties ?? {}).filter(([name]) => !omitted.includes(name));
	return { ...tool, inputSchema: { ...tool.inputSchema, properties: { ...Object.fromEntries(listed), place: { type: "string" } } } };
}

/** Everything an MCP client loads. Fixed for the life of the process: see plugin-tools.ts. */
function metaTools(hybrid: boolean, disabled: ReadonlySet<string>): Tool[] {
	const execute: Tool = {
		name: "execute",
		description: (hybrid ? HYBRID_USAGE : "") + USAGE + buildDeclaration((tool) => disabled.has(tool)),
		inputSchema: EXECUTE_SCHEMA,
		annotations: { title: "Execute Tart code", openWorldHint: false },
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
	const placeTools = [...pluginTools.map(({ name }) => name), "define", "libs"].filter((name) => !disabled.has(name));
	let live: Promise<Live> | undefined;
	const wakers = new Set<() => void>();

	inner.onChanged(() => {
		live = undefined;
		for (const wake of [...wakers]) wake();
	});

	const fetchLive = async (): Promise<Live> => {
		const tools = await inner.list();
		const catalog = parseCatalog(tools.filter((tool) => !disabled.has(baseNameOf(tool.name))));
		return { ...catalog, windows: windowsIn(tools) ?? NO_WINDOWS };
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
			throw new Error(NO_PLACE);
		}
	};

	/** Knows the tool, or throws what the agent can do about it. */
	const resolveTool = ({ toolNamed }: Target, base: string, current: Live): Tool => {
		const tool = toolNamed(base);
		if (tool) return tool;
		throw unknownTool(base, current.baseTools.map((candidate) => candidate.name));
	};

	/** A value as printed within `limit`, with the rest kept for `tart.out`. */
	const show = ({ printed, whole }: Pick<Returned, "printed" | "whole">, limit: number, chars: () => number): string => {
		const marker = printed.left === undefined ? "" : spill.marker(printed, whole, chars());
		const sections = printed.sections && `\n${spill.cap(printed.sections, Math.max(limit / 2, limit - printed.text.length))}`;
		return printed.text + marker + sections;
	};

	const nameIn = ({ window }: Target, base: string) => `${window.handle}__${base}`;

	const runExecute = async (
		code: string,
		luau: LuauPayload | undefined,
		maxReturnChars: number,
		limits: CallLimits,
		onProgress?: (update: ProgressUpdate) => void,
	): Promise<CallToolResult> => {
		const collectedImages: CollectedImage[] = [];
		/** The call that failed last, whose pictures show why. */
		let failed: { why: string; images: CollectedImage[] } | undefined;
		/** The last answers, for a script that forgets to return one. */
		const given: { tool: string; reply: InvokeResult }[] = [];
		let answered = 0;
		const deadline = new Deadline(timeoutMs, limits);

		const route = async (base: string, args: Record<string, unknown>, limits: CallLimits, place?: string): Promise<InvokeResult> => {
			if (base === "tart_help") {
				const current = await readLive();
				const shown = current.windows.open.length > 0 ? current.baseTools : [...current.baseTools, ...pluginTools.filter((tool) => !disabled.has(tool.name))];
				const asked = typeof args.tool === "string" ? args.tool : typeof args.query === "string" ? args.query : undefined;
				return { kind: "reply", value: { text: searchCatalog(shown, asked, args.full === true) } };
			}
			if (base === "tart_out") {
				const read = spill.read(typeof args.id === "string" ? args.id : "", {
					offset: typeof args.offset === "number" ? args.offset : undefined,
					limit: typeof args.limit === "number" ? args.limit : undefined,
					grep: typeof args.grep === "string" ? args.grep : undefined,
				});
				if (!read.ok) throw new Error(read.text);
				return { kind: "reply", value: { text: read.text } };
			}
			if (base === "tart_places") return { value: (await readLive()).windows.open.map((window) => window.handle) };
			if (disabled.has(base)) throw new Error(`Tool "${base}" is disabled.`);
			if (base === "tart_status") return callTool(base, base, args, limits);

			if (base === "open") return { value: ((await callTool(base, base, args, limits)).value as { data: unknown }).data };
			if (base === "close" && place === undefined) throw new Error('close() is a method of a place: tart.place("<handle>").close(), or of what tart.open() gave. tart.status() says which windows Tart opened');

			// Said before looking for a window: no plugin, however new, names a tool almost like one of these.
			const known = pluginTools.map((tool) => tool.name);
			if (!isPluginTool(base) && !SERVER_TOOLS.has(base) && findClosestToolName(base, known)) throw unknownTool(base, known);

			const asked = place ?? (SERVER_TOOLS.has(base) && typeof args.place === "string" ? args.place : undefined);
			const target = await findTarget(asked, (handle) => `tart.place("${handle}").${base}(...)`, limits);
			if (SERVER_TOOLS.has(base)) return callTool(base, base, { ...args, place: target.window.handle }, limits);

			const tool = resolveTool(target, base, await readLive());
			const problem = findArgumentProblem(tool, withoutServerParams(args));
			const signature = () => signatureOf({ ...tool, name: base });
			if (problem) throw new Error(`tart.${base} ${problem}. Use ${signature()}`);
			// JSON by default, so the script can filter and count before it returns.
			const asData = answersAsData(base, args) && args.format === undefined;
			return callTool(nameIn(target, base), base, asData ? { ...args, format: "json" } : args, limits, signature);
		};

		const callTool = async (name: string, base: string, args: Record<string, unknown>, limits: CallLimits, signature?: () => string): Promise<InvokeResult> => {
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

			const textParts: string[] = [];
			const images: { type: "image"; data: string; mimeType: string }[] = [];
			for (const block of result.content ?? []) {
				if (block.type === "image") images.push(block);
				else if (block.type === "text") textParts.push(block.text);
			}
			const text = textParts.join("\n");
			if (result.isError) {
				const why = withErrorHint(text || `${base} failed`, { toolName: base, signature: signature?.() });
				failed = { why, images };
				throw new Error(why);
			}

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
			// Parsing it again to be sure would cost as much as the reply did.
			const repeatsData = data === undefined || (text.startsWith("{") && text.endsWith("}"));
			return { kind: base === "run_luau" && result.structuredContent ? "snippet" : "reply", value: reply, text: repeatsData ? undefined : text };
		};

		/** Every answer under its own name, so a script that forgot to return costs no second turn and no clean-up step passes for the result. */
		const renderUnreturned = (heading: string, room = maxReturnChars): string => {
			if (given.length === 0) return "(finished without a `return`)";
			const share = Math.max(MIN_UNRETURNED_CHARS, Math.floor(room / given.length));
			const answers = given.map(({ tool, reply }) => {
				const images = (reply.value as { images?: unknown[] } | null)?.images?.length ?? 0;
				const unseen = images > 0 ? `\n(${images} image${images > 1 ? "s" : ""} not shown: return the reply to see ${images > 1 ? "them" : "it"})` : "";
				const value = reply.kind ? asReply(reply.kind, reply.value as Record<string, unknown>) : reply.value;
				return `${tool}: ${show({ printed: printReturn(value, share), whole: () => renderReturn(value) }, share, () => JSON.stringify(reply.value).length)}${unseen}`;
			});
			const skipped = answered > given.length ? `, last ${given.length} of ${answered} calls` : "";
			return [`(${heading}${skipped})`, ...answers].join("\n");
		};

		const execResult = await executor.execute(code, {
			deadline,
			luau,
			limit: maxReturnChars,
			tools: placeTools,
			invoke: async (base, args, limits, place) => {
				const reply = await route(base, args, limits, place);
				answered += 1;
				if (given.push({ tool: base.replace(/^tart_/, ""), reply }) > MAX_UNRETURNED) given.shift();
				return reply;
			},
		});

		const sections: string[] = [];
		if (execResult.logs.length > 0) sections.push(`[console]\n${spill.cap(execResult.logs.join("\n"), Math.min(MAX_CONSOLE_CHARS, maxReturnChars / 2))}`);

		if (execResult.error) {
			sections.push(withErrorHint(execResult.error, { code, tools: pluginTools.map((tool) => tool.name) }));
			// Those calls did what they do, and without their answers the agent would make them all again to know.
			if (given.length > 0) sections.push(renderUnreturned("these calls had already answered", MAX_BEFORE_ERROR_CHARS));
			// Images of the calls that worked are never attached: they'd cost vision tokens for nothing.
			const failure = errorResult(spill.cap(sections.join("\n\n"), maxReturnChars));
			// The script may have caught that one, and ended on something else.
			return { ...failure, content: [...failure.content, ...(failed && execResult.error.includes(failed.why) ? failed.images : [])] };
		}

		const { returned } = execResult;
		if (returned) sections.push(show(returned, maxReturnChars, () => returned.chars));
		else if (sections.length === 0) sections.push(renderUnreturned("no `return`; what each call gave"));
		const images = execResult.images.map((index) => collectedImages[index]!);
		return { content: [{ type: "text", text: hintOnce(sections.join("\n\n")) }, ...images] };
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
					try {
						luau = luauFiles.load(luau);
					} catch (err) {
						return errorResult((err as Error).message);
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
					luauFiles.edited(outcome.from, luau);
					if (code.trim().length === 0) code = outcome.sent.code;
				}
				if (code.trim().length === 0) {
					if (typeof luau === "string" && luau.trim().length > 0) {
						code = "return await tart.run_luau({ code: luau });";
					} else if (luau && typeof luau === "object") {
						const keys = Object.keys(luau);
						const first = keys[0] ?? "script";
						return errorResult(`When \`luau\` is an object map (keys: ${keys.join(", ") || "none"}), also pass \`code\` (e.g. \`return await tart.run_luau({ code: luau.${first} });\`). Only a plain string \`luau\` runs automatically without \`code\`.`);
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
					const target = await findTarget(typeof place === "string" ? place : undefined, (handle) => `place: "${handle}"`, limits);
					resolveTool(target, name, await readLive());
					return await inner.call(nameIn(target, name), own, onProgress, limits);
				} catch (err) {
					return errorResult((err as Error).message);
				}
			}
			return errorResult(`Unknown tool "${name}". Use "execute" (with tart.${name} or tart.help()).`);
		},
		// The list never changes, so there is never anything to tell a client.
		onChanged: () => {},
		offChanged: () => {},
	};
}
