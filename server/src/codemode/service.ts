import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import { config } from "../config.js";
import type { ToolService } from "../mcp.js";
import type { ProgressUpdate } from "../bridge/session.js";
import { isLiveQuery, isServerQuery, liveQueryTool, queryCode, queryTool } from "../query.js";
import { QuickJsExecutor, type CodeExecutor } from "./executor.js";
import { findClosestToolName, withErrorHint } from "./error-hints.js";
import { LuauHistory, type LuauEdit, type LuauPayload } from "./luau-history.js";
import { isPluginTool, pluginTools } from "./plugin-tools.js";
import { renderReturn } from "./render.js";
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
const HYBRID_USAGE = "For jobs of two or more steps; the direct tools suit a single one. ";

const HYBRID_DIRECT_TOOLS = new Set(["run_luau", "query", "playtest"]);
/** Served by the Gizmo server itself, so they are listed even while no Studio is connected. */
const SERVER_TOOLS = new Set(["gizmo_status", "define", "libs"]);
/** The server routes these for any tool, so a tool's own schema needn't name them. */
const ROUTING_PARAMS = new Set(["context", "player", "retryKey", "ifRevision"]);

// A plugin that lost its server retries after 1s, then 2s. Outlasting that costs less than a failed turn.
const RECONNECT_GRACE_MS = 3_500;
const CONNECTED_PLACE_RE = /^connected: "(.*)" placeId=(\S+) /gm;
const BUILDS_PARTS_RE = /(?:Instance\.new|gizmo\.Make)\(\s*["'](?:\w*Part|Model)["']|CreateMeshPartAsync/;
const BUILD_TIP = 'tip: gizmo.help("build") has the rules for building scenes and models.';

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
	/** How long a call waits for Studio to come back when none is connected. */
	reconnectGraceMs?: number;
}

interface ConnectedPlace {
	name: string;
	placeId: string;
}

function errorResult(text: string): CallToolResult {
	return { content: [{ type: "text", text }], isError: true };
}

/** The registry's own rule for turning a place's name into a tool prefix. */
function toPrefix(placeName: string): string {
	return placeName.replace(/[^A-Za-z0-9_]/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "").slice(0, 24).toLowerCase();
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

/** Collects image indices referenced in a returned JS value so unreturned images aren't attached. */
function collectReferencedImageIndices(value: unknown, maxIndex: number, out = new Set<number>()): Set<number> {
	if (!value || typeof value !== "object") return out;
	if (Array.isArray(value)) {
		for (const item of value) collectReferencedImageIndices(item, maxIndex, out);
		return out;
	}
	const rec = value as Record<string, unknown>;
	if (
		typeof rec.index === "number" &&
		Number.isInteger(rec.index) &&
		rec.index >= 0 &&
		rec.index < maxIndex &&
		typeof rec.mimeType === "string" &&
		typeof rec.bytes === "number"
	) {
		out.add(rec.index);
	}
	for (const val of Object.values(rec)) {
		collectReferencedImageIndices(val, maxIndex, out);
	}
	return out;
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
	return [execute, ...direct.map((tool) => (isLiveQuery(tool) ? queryTool(tool.name) : tool))];
}

export function codeModeService(inner: ToolService, options: CodeModeOptions = {}): ToolService {
	const disabled = options.disabledTools ?? config.disabledTools;
	const timeoutMs = options.timeoutMs ?? config.codeTimeoutMs;
	const hybrid = options.hybrid ?? config.mode === "hybrid";
	const reconnectGraceMs = options.reconnectGraceMs ?? RECONNECT_GRACE_MS;
	const history = new LuauHistory();
	const spill = options.spillStore ?? defaultSpillStore;
	let executor = options.executor;
	if (!executor) {
		const quickJs = new QuickJsExecutor();
		quickJs.prepare();
		executor = quickJs;
	}

	const listed = metaTools(hybrid, disabled);
	let catalog: Catalog | undefined;
	let changeEpoch = 0;
	let gaveUpWaiting = false;
	let sentBuildTip = false;
	const reconnectWaiters = new Set<() => void>();

	inner.onChanged(() => {
		changeEpoch += 1;
		catalog = undefined;
		for (const wake of [...reconnectWaiters]) wake();
	});

	const readCatalog = async (): Promise<Catalog> => {
		if (catalog) return catalog;
		const epoch = changeEpoch;
		const shown = (await inner.list())
			.filter((tool) => !disabled.has(baseNameOf(tool.name)))
			.map((tool) => (isServerQuery(tool) ? liveQueryTool(tool.name) : tool));
		const next = parseCatalog(shown);
		if (epoch === changeEpoch) catalog = next;
		return next;
	};

	const hasStudio = (current: Catalog) => current.baseTools.some((tool) => !SERVER_TOOLS.has(tool.name));

	/** The live tools, after giving a Studio that is just reconnecting a moment to show up. */
	const readConnectedCatalog = async (): Promise<Catalog> => {
		const giveUpAt = Date.now() + reconnectGraceMs;
		for (;;) {
			const current = await readCatalog();
			if (hasStudio(current)) {
				gaveUpWaiting = false;
				return current;
			}
			const remaining = giveUpAt - Date.now();
			if (gaveUpWaiting || remaining <= 0) {
				gaveUpWaiting = true;
				return current;
			}
			await new Promise<void>((resolve) => {
				const wake = () => {
					clearTimeout(timer);
					reconnectWaiters.delete(wake);
					resolve();
				};
				const timer = setTimeout(wake, remaining);
				reconnectWaiters.add(wake);
			});
		}
	};

	const readConnectedPlaces = async (): Promise<ConnectedPlace[]> => {
		const status = await inner.call("gizmo_status", {});
		const text = status.content.map((block) => (block.type === "text" ? block.text : "")).join("\n");
		return [...text.matchAll(CONNECTED_PLACE_RE)].map(([, name, placeId]) => ({ name: name!, placeId: placeId! }));
	};

	/** What `gizmo.places()` lists. One open place needs no prefix, so its name only comes from status. */
	const readPlaceNames = async (current: Catalog): Promise<readonly string[]> =>
		current.places.length > 0 ? current.places : (await readConnectedPlaces()).map((place) => place.name);

	/** The live name of `base` in `place`, or a throw that says what the agent can do about it. */
	const resolveTool = async (current: Catalog, base: string, place: string | undefined): Promise<string> => {
		let prefix = "";
		if (place !== undefined) {
			const open = await readPlaceNames(current);
			const match = open.find((name) => name === place) ?? open.find((name) => toPrefix(name) === toPrefix(place));
			if (!match) throw new Error(`No open place "${place}". Open: ${open.join(", ") || "none"}.`);
			if (current.places.length > 0) prefix = `${match}__`;
		}

		const name = `${prefix}${base}`;
		if (current.byName.has(name)) return name;
		if (!hasStudio(current) && (isPluginTool(base) || findClosestToolName(base, pluginTools.map((tool) => tool.name)))) {
			throw new Error(
				"No Roblox Studio place is connected. Open the place in Studio and press Connect in the Gizmo panel (Plugins tab); gizmo.status() shows what the server sees.",
			);
		}
		const available = current.baseTools.map((tool) => tool.name);
		if (current.places.length > 1 && place === undefined && available.includes(base)) {
			throw new Error(`Several places are open: ${current.places.join(", ")}. Use gizmo.place("${current.places[0]}").${base}(...).`);
		}
		if (isPluginTool(base) && !available.includes(base)) {
			throw new Error(`The Gizmo plugin in this Studio is too old to have ${base}. Update it from the Gizmo panel, then reconnect.`);
		}
		const suggestion = findClosestToolName(base, available);
		const didYouMean = suggestion ? ` Did you mean gizmo.${suggestion}(...)?` : "";
		throw new Error(`Unknown Gizmo tool "${base}".${didYouMean} Available: ${available.join(", ")}.`);
	};

	/** `define` and `libs` belong to the server, which finds their place by argument and not by prefix. */
	const withPlaceArgument = async (args: Record<string, unknown>, place: string): Promise<Record<string, unknown>> => {
		const matches = (await readConnectedPlaces()).filter((open) => toPrefix(open.name) === toPrefix(place));
		if (matches.length !== 1) throw new Error(`"${place}" names ${matches.length} open places, so its libraries can't be told apart.`);
		return { ...args, place: matches[0]!.placeId };
	};

	const runExecute = async (
		code: string,
		luau: LuauPayload | undefined,
		maxReturnChars: number,
		onProgress?: (update: ProgressUpdate) => void,
	): Promise<CallToolResult> => {
		const collectedImages: CollectedImage[] = [];
		let latestRevisionNotice: string | undefined;
		let resetDeadline: (() => void) | undefined;
		let builtParts = false;
		let lastReply: { tool: string; value: unknown } | undefined;

		const invoke = async (base: string, args: Record<string, unknown>, place?: string): Promise<unknown> => {
			if (base === "gizmo_help") {
				const current = await readCatalog();
				const live = hasStudio(current) ? current.baseTools : [...current.baseTools, ...pluginTools.filter((tool) => !disabled.has(tool.name))];
				const asked = typeof args.tool === "string" ? args.tool : typeof args.query === "string" ? args.query : undefined;
				if (/^build/i.test(asked ?? "")) sentBuildTip = true;
				return { text: searchCatalog(live, asked, args.full === true) };
			}
			if (base === "gizmo_out") {
				const read = spill.read(typeof args.id === "string" ? args.id : "", {
					offset: typeof args.offset === "number" ? args.offset : undefined,
					limit: typeof args.limit === "number" ? args.limit : undefined,
					grep: typeof args.grep === "string" ? args.grep : undefined,
				});
				if (!read.ok) throw new Error(read.text);
				return { text: read.text };
			}
			if (disabled.has(base)) throw new Error(`Tool "${base}" is disabled.`);

			let callName = base;
			let callArgs = args;
			if (SERVER_TOOLS.has(base)) {
				if (place !== undefined && base !== "gizmo_status") callArgs = await withPlaceArgument(args, place);
			} else {
				const current = await readConnectedCatalog();
				callName = await resolveTool(current, base, place);
				const tool = current.byName.get(callName)!;
				const own = Object.fromEntries(Object.entries(args).filter(([key]) => !ROUTING_PARAMS.has(key)));
				const problem = findArgumentProblem(tool, own);
				if (problem) throw new Error(`gizmo.${base} ${problem}. Use ${signatureOf({ ...tool, name: base })}`);
				if (isLiveQuery(tool)) {
					const { context, player, ...query } = args;
					const reply = (await callTool(callName.replace(/query$/, "run_luau"), "query", {
						code: queryCode(query),
						format: "json",
						...(context === undefined ? {} : { context }),
						...(player === undefined ? {} : { player }),
					})) as { data?: { value?: unknown } };
					return reply.data?.value === undefined ? reply : { data: reply.data.value };
				}
				if (base === "run_luau") {
					if (typeof args.code === "string" && BUILDS_PARTS_RE.test(args.code)) builtParts = true;
					// JSON by default, so the script can filter and count before it returns.
					if (args.format === undefined) callArgs = { ...args, format: "json" };
				}
			}
			return callTool(callName, base, callArgs);
		};

		const callTool = async (name: string, base: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
			const forwardProgress = (update: ProgressUpdate) => {
				resetDeadline?.();
				onProgress?.({ ...update, message: update.message ? `[${base}] ${update.message}` : `[${base}]` });
			};
			const result = await inner.call(name, args, forwardProgress);
			resetDeadline?.();

			const textParts: string[] = [];
			const imageRefs: { index: number; mimeType: string; bytes: number }[] = [];
			for (const block of result.content ?? []) {
				if (block.type === "text") {
					if (REVISION_NOTICE_RE.test(block.text)) latestRevisionNotice = block.text;
					else textParts.push(block.text);
				} else if (block.type === "image") {
					const index = collectedImages.length;
					collectedImages.push({ type: "image", data: block.data, mimeType: block.mimeType });
					imageRefs.push({ index, mimeType: block.mimeType, bytes: Math.floor((block.data.length * 3) / 4) });
				}
			}

			const text = textParts.join("\n");
			if (result.isError) {
				const tool = (await readCatalog()).baseTools.find((candidate) => candidate.name === base);
				throw new Error(withErrorHint(text || `${base} failed`, { toolName: base, signature: tool && signatureOf(tool) }));
			}

			// Structured data replaces the text that repeats it.
			const data = result.structuredContent ?? tryParseJson(text);
			const reply: Record<string, unknown> = data !== undefined ? { data } : { text };
			if (imageRefs.length > 0) reply.images = imageRefs;
			lastReply = { tool: base, value: reply };
			return reply;
		};

		const execResult = await executor.execute(code, {
			timeoutMs,
			places: /\bplaces\s*\(/.test(code) ? await readPlaceNames(await readCatalog()) : [],
			luau,
			invoke,
			onResetDeadline: (reset) => {
				resetDeadline = reset;
			},
		});

		const sections: string[] = [];
		if (execResult.logs.length > 0) sections.push(`[console]\n${execResult.logs.join("\n")}`);

		if (execResult.error) {
			const tools = (catalog?.baseTools ?? pluginTools).map((tool) => tool.name);
			sections.push(withErrorHint(execResult.error, { code, tools }));
			if (latestRevisionNotice) sections.push(latestRevisionNotice);
			// Images from a failed run are never attached: they'd cost vision tokens for nothing.
			return errorResult(spill.cap(sections.join("\n\n"), maxReturnChars).text);
		}

		let { value } = execResult;
		if (value === undefined && sections.length === 0) {
			sections.push(lastReply ? `(no \`return\`; the last call, ${lastReply.tool}, gave this)` : "(finished without a `return`)");
			value = lastReply?.value;
		}
		// Only attach images whose `{index, mimeType, bytes}` ref was actually returned by the script.
		const images = [...collectReferencedImageIndices(value, collectedImages.length)].map((index) => collectedImages[index]!);
		if (value !== undefined) sections.push(spill.cap(renderReturn(value), maxReturnChars).text);
		if (latestRevisionNotice) sections.push(latestRevisionNotice);
		if (builtParts && !sentBuildTip) {
			sentBuildTip = true;
			sections.push(BUILD_TIP);
		}

		const text = sections.filter(Boolean).join("\n\n");
		return { content: [...(text || images.length === 0 ? [{ type: "text" as const, text: text || "(empty)" }] : []), ...images] };
	};

	return {
		list: () => listed,
		call: async (name, args, onProgress): Promise<CallToolResult> => {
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

				return runExecute(code, luau, maxReturnChars, onProgress);
			}
			if (hybrid && HYBRID_DIRECT_TOOLS.has(name) && !disabled.has(name)) {
				try {
					return await inner.call(await resolveTool(await readConnectedCatalog(), name, undefined), args, onProgress);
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
