import { queryCall } from "./query.js";
import { runPlaytestOnce } from "./playtest-run.js";
import { withServerTools } from "./codemode/plugin-tools.js";
import { codeModeService } from "./codemode/service.js";
import { createHash } from "node:crypto";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
	CallToolRequestSchema,
	ErrorCode,
	ListToolsRequestSchema,
	type CallToolResult,
	type Tool,
	type ToolAnnotations,
} from "@modelcontextprotocol/sdk/types.js";
import { config, log } from "./config.js";
import { callWithLibs } from "./lib-ship.js";
import { unsure, type AskedCall } from "./bridge/calls.js";
import { RequestLimits, type CallLimits } from "./limits.js";
import { LIB_NAME_RE, defaultLibStore, hashSource } from "./libs.js";
import { RETRY_KEY, type ToolDefinition, type ToolResult } from "./protocol.js";
import { settle } from "./postprocess.js";
import { StdinMessages } from "./stdin-messages.js";
import { RetryCache } from "./retry-cache.js";
import { DEFAULT_MAX_RETURN_CHARS, defaultSpillStore } from "./spill.js";
import type { ExposedTool, SessionRegistry } from "./bridge/registry.js";
import { routeFor } from "./bridge/routing.js";
import { findWindows, listedName, windowsIn, withWindows, withoutWindows, type Windows } from "./bridge/windows.js";
import type { ProgressUpdate, Session } from "./bridge/session.js";

const EAGER_TOOLS = new Set(["run_luau", "playtest"]);

const queryMode = process.env.GIZMO_QUERY_MODE ?? "query";
const listsQuery = queryMode === "query" || queryMode === "defer";
const helperHint = "Prefer gizmo.Find, gizmo.Rows, gizmo.Count and gizmo.Grep over loops in run_luau. Return plain tables. ";

/** How classic mode shows the tools. GIZMO_QUERY_MODE only changes this: the other modes describe their tools themselves. */
export function classicTools(tools: readonly Tool[]): Tool[] {
	const own = new Set(tools.map((tool) => tool.name));
	return withServerTools(withoutWindows(tools))
		.filter((tool) => listsQuery || own.has(tool.name) || !/(^|__)query$/.test(tool.name))
		.map((tool) => {
			const takesHint = (listsQuery || queryMode === "helpers") && /(^|__)run_luau$/.test(tool.name) && tool.description?.includes("gizmo.Rows");
			if (!takesHint) return tool;
			const luau: Tool = { ...tool, description: helperHint + tool.description };
			if (queryMode === "defer" && !own.has(tool.name.replace(/run_luau$/, "query"))) {
				luau._meta = { ...luau._meta };
				delete luau._meta["anthropic/alwaysLoad"];
			}
			return luau;
		});
}

const SERVER_INSTRUCTIONS =
	"Before calling a tool, group work whose inputs are already known. " +
	"Use one call when the tool accepts a list. Send independent reads together where the client supports it. " +
	"Wait when a result determines the next input or when actions share mutable Studio state. " +
	(listsQuery ? "Prefer query for Edit inspection. For custom logic or edits use run_luau. " + helperHint :
		queryMode === "helpers" ? helperHint :
		"For custom counts, filters or property lists, one run_luau read can return the exact result as a plain table, not a JSON string. ") +
	"For one-shot playtest checks, use playtest with action:'run' (pass server/client Luau and/or logs:true) instead of separate start/get_logs/stop calls. " +
	"Answer once the results cover the question. " +
	"Look up additional tools only when you need their capabilities. " +
	"Use one run_timeline for a planned playtest and put known profiling targets in one profile_scripts call. " +
	"Wait for mount_story with keep=true to finish before calling audit_ui on that mount.\n\n" +
	"For a security audit, start with the project's server-side remote handlers and the validation helpers they call. " +
	"Check authorization, input validation, server-owned state, and rate limits before recommending fixes.";

const RETRY_KEY_DESCRIPTION =
	"Optional. An id you choose for this attempt. Reuse the same value when retrying " +
	"after a timeout and the first result is returned instead of the work running twice.";

/**
 * What the stdio MCP server needs from whoever owns the tools. The primary process serves it
 * from its registry; a proxy process serves it over a socket to the primary (see proxy.ts).
 */
export interface ToolService {
	list(): Tool[] | Promise<Tool[]>;
	call(name: string, args: Record<string, unknown>, onProgress?: (update: ProgressUpdate) => void, limits?: CallLimits, asked?: AskedCall): Promise<CallToolResult>;
	/** Fires whenever the tool list may have changed. */
	onChanged(listener: () => void): void;
	offChanged(listener: () => void): void;
}

/**
 * Served by this process, not by a plugin, so it's there even when no place is connected. It's
 * the first thing to call when tools are listed but every call says the place isn't connected.
 */
const STATUS_TOOL: Tool = {
	name: "gizmo_status",
	description:
		"Reports what this Gizmo server can see: the port it owns, every Studio session connected to it " +
		"(place name and id), places it remembers from earlier, and where the auth token lives. Call it " +
		"first when tools are listed but a call says the place isn't connected.",
	inputSchema: { type: "object", properties: {} },
	annotations: { title: "Gizmo status", readOnlyHint: true },
};

const DEFINE_TOOL: Tool = {
	name: "define",
	description:
		"Define or update one or more reusable Luau libraries stored per place on the Gizmo server and exposed as `gizmo.lib.<Name>` in Edit, server, client, and game-VM snippets. Pass `{name, source}` or `{libs: {Name: source, ...}}`. Compiles immediately and returns `{name, hash, exports}` (or `{libs: [...]}`). Pass `source: \"\"` to delete.",
	inputSchema: {
		type: "object",
		properties: {
			name: { type: "string", description: "PascalCase identifier (e.g. `Build`, `Kit`)." },
			source: { type: "string", description: "Luau module source returning a table of helpers. Empty string deletes the library." },
			libs: {
				type: "object",
				description: "Optional batch map `{Name: source, ...}` to define multiple libraries in one call.",
				additionalProperties: { type: "string" },
			},
			place: { type: "string", description: "Optional place name when multiple Studio windows are connected." },
		},
	},
	annotations: { title: "Define reusable Luau library", idempotentHint: true },
};

const LIBS_TOOL: Tool = {
	name: "libs",
	description: "List reusable Luau libraries stored for this place (`name`, `hash`, `exports`, `bytes`).",
	inputSchema: {
		type: "object",
		properties: {
			place: { type: "string", description: "Optional place name when multiple Studio windows are connected." },
		},
	},
	annotations: { title: "List Luau libraries", readOnlyHint: true, idempotentHint: true },
};

function resolveEditSession(registry: SessionRegistry, place?: string): { session?: Session; error?: string } {
	const { open } = registry.windows();
	if (open.length === 0) {
		return { error: "No Roblox Studio place is connected. Open a place with the Gizmo plugin enabled." };
	}
	const found = place ? findWindows(open, place) : open;
	if (found.length === 1) return { session: registry.windowNamed(found[0]!.handle) };
	const handles = (found.length > 0 ? found : open).map((window) => window.handle).join(", ");
	return { error: found.length > 0 ? `Several places are open: ${handles}. Pass \`place\`.` : `No open place "${place}". Open: ${handles}.` };
}

async function defineSingleLib(
	session: Session,
	name: string,
	source: string,
	limits?: CallLimits,
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; error: string }> {
	if (!LIB_NAME_RE.test(name)) {
		return { ok: false, error: `Invalid library name "${name}". Must match ${LIB_NAME_RE} (e.g. "Build").` };
	}
	if (source.trim().length === 0) {
		const existed = defaultLibStore.delete(session.placeId, name);
		session.shippedLibs.set(name, ""); // the next call tells Studio to drop it
		return { ok: true, data: { name, deleted: existed } };
	}
	const hash = hashSource(source);
	try {
		const reply = await session.call("run_luau", {
			code: "return nil",
			format: "json",
			_defineLib: { name, hash, source },
		}, undefined, limits);
		if (reply.isError) {
			const text = reply.content.map((c) => (c.type === "text" ? c.text : "")).filter(Boolean).join("\n");
			return { ok: false, error: text || `Failed to compile library ${name}` };
		}
		const structured = reply.structuredContent as { value?: { exports?: unknown } } | undefined;
		const rawExports =
			structured?.value && typeof structured.value === "object"
				? (structured.value as { exports?: unknown }).exports
				: undefined;
		const exportsList = Array.isArray(rawExports) ? rawExports.map(String) : [];
		const stored = defaultLibStore.set(session.placeId, name, source, exportsList);
		session.shippedLibs.set(name, stored.hash);
		return { ok: true, data: { name: stored.name, hash: stored.hash, exports: stored.exports } };
	} catch (err) {
		return { ok: false, error: (err as Error).message };
	}
}

async function handleDefine(registry: SessionRegistry, args: Record<string, unknown>, limits?: CallLimits): Promise<CallToolResult> {
	const place = typeof args.place === "string" ? args.place : undefined;
	const { session, error } = resolveEditSession(registry, place);
	if (!session) return errorResult(error ?? "No connected Studio session.");

	if (args.libs && typeof args.libs === "object" && !Array.isArray(args.libs)) {
		const entries = Object.entries(args.libs as Record<string, unknown>);
		if (entries.length === 0) {
			return errorResult("`libs` map is empty.");
		}
		const results: Record<string, unknown>[] = [];
		for (const [rawName, rawSource] of entries) {
			if (typeof rawSource !== "string") {
				return errorResult(`Library "${rawName}" source must be a string.`);
			}
			const res = await defineSingleLib(session, rawName.trim(), rawSource, limits);
			if (!res.ok) return errorResult(res.error);
			results.push(res.data);
		}
		const data = { libs: results };
		return { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data };
	}

	const name = typeof args.name === "string" ? args.name.trim() : "";
	const source = typeof args.source === "string" ? args.source : undefined;
	if (source === undefined) {
		return errorResult("Pass `{name, source}` or `{libs: {Name: source, ...}}`.");
	}
	const res = await defineSingleLib(session, name, source, limits);
	if (!res.ok) return errorResult(res.error);
	return { content: [{ type: "text", text: JSON.stringify(res.data) }], structuredContent: res.data };
}

function handleLibs(registry: SessionRegistry, args: Record<string, unknown>): CallToolResult {
	const place = typeof args.place === "string" ? args.place : undefined;
	const { session, error } = resolveEditSession(registry, place);
	if (!session) return errorResult(error ?? "No connected Studio session.");
	const libs = defaultLibStore.list(session.placeId);
	const data = { place: session.placeName, libs };
	return { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data };
}

/** `_meta.places` is for sessions from an older build, which can share this bridge and route with it. */
function statusReport(registry: SessionRegistry): CallToolResult {
	const lines = [`gizmo pid ${process.pid} on port ${config.port}`, ...registry.describe()];
	if (!registry.hasSessions()) {
		lines.push(
			`token: ${config.tokenPath} (the Gizmo panel's Token field must hold this file's contents)`,
			"Open the Gizmo panel in Studio (Plugins tab) and read its status word: 'refused' is a wrong token or an old plugin, " +
				"'not connected' means Connect wasn't pressed, 'connecting' that never ends means nothing listens on that port.",
		);
	}
	return { content: [{ type: "text", text: lines.join("\n") }], _meta: { places: registry.windows().open } };
}

export function localService(registry: SessionRegistry): ToolService {
	const retries = new RetryCache();
	return {
		list: () => [withWindows(STATUS_TOOL, registry.windows()), DEFINE_TOOL, LIBS_TOOL, ...registry.list().map(advertise)],
		call: (name, args, onProgress, limits, asked) => {
			if (name === STATUS_TOOL.name) return Promise.resolve(statusReport(registry));
			if (name === DEFINE_TOOL.name) return handleDefine(registry, args, limits);
			if (name === LIBS_TOOL.name) return Promise.resolve(handleLibs(registry, args));
			return callLocal(registry, retries, name, args, onProgress, limits, asked);
		},
		onChanged: (listener) => void registry.on("changed", listener),
		offChanged: (listener) => void registry.off("changed", listener),
	};
}

const CODE_MODE_INSTRUCTIONS =
	"Gizmo reads, edits, playtests and captures the open Roblox Studio place, all through its one `execute` tool.";

const HYBRID_MODE_INSTRUCTIONS =
	"Gizmo reads, edits, playtests and captures the open Roblox Studio place. Use `query`, `run_luau` or `playtest` for a single step, and `execute` for anything longer.";

/** Adds the tools this server builds out of the plugin's own. */
export function enhancedService(service: ToolService): ToolService {
	let listing: Promise<{ ownQueries: ReadonlySet<string>; windows: Windows | undefined }> | undefined;
	service.onChanged(() => {
		listing = undefined;
	});
	const readListing = () =>
		(listing ??= Promise.resolve(service.list()).then(
			(tools) => ({
				ownQueries: new Set(tools.map((tool) => tool.name).filter((name) => /(^|__)query$/.test(name))),
				windows: windowsIn(tools),
			}),
			(err) => {
				listing = undefined;
				throw err;
			},
		));
	/** A plugin that brought its own `query` keeps it. */
	const isOwnQuery = async (name: string) => {
		const { ownQueries, windows } = await readListing();
		return ownQueries.has(listedName(windows, name));
	};

	return {
		list: async () => withServerTools(await service.list()),
		call: async (name, args, onProgress, limits) => {
			if (/(^|__)playtest$/.test(name) && args.action === "run") {
				return runPlaytestOnce(service, name, args, onProgress, limits);
			}
			if (/(^|__)query$/.test(name) && !(await isOwnQuery(name))) {
				try {
					const result = await service.call(name.replace(/query$/, "run_luau"), queryCall(args), onProgress, limits);
					const reply = result.structuredContent as { value?: Record<string, unknown> } | undefined;
					if (result.isError || !reply?.value) return result;
					const [, ...notices] = result.content;
					return { ...result, content: [{ type: "text", text: JSON.stringify(reply.value) }, ...notices], structuredContent: reply.value };
				} catch (err) {
					return errorResult((err as Error).message);
				}
			}
			return service.call(name, args, onProgress, limits);
		},
		onChanged: (listener) => service.onChanged(listener),
		offChanged: (listener) => service.offChanged(listener),
	};
}

export async function startMcp(service: ToolService): Promise<Server> {
	const enhanced = enhancedService(service);
	const exposed =
		config.mode === "classic"
			? { ...enhanced, list: async () => classicTools(await service.list()) }
			: codeModeService(enhanced, { hybrid: config.mode === "hybrid" });
	const instructions =
		config.mode === "code"
			? CODE_MODE_INSTRUCTIONS
			: config.mode === "hybrid"
				? HYBRID_MODE_INSTRUCTIONS
				: SERVER_INSTRUCTIONS;

	const server = new Server(
		{ name: "gizmo", version: "0.1.0" },
		{ capabilities: { tools: { listChanged: true } }, instructions },
	);

	let listed: string | undefined;
	server.setRequestHandler(ListToolsRequestSchema, async () => {
		const tools = await exposed.list();
		listed = JSON.stringify(tools);
		return { tools };
	});

	server.setRequestHandler(CallToolRequestSchema, async (request, { signal }): Promise<CallToolResult> => {
		const progressToken = request.params._meta?.progressToken;
		const onProgress =
			progressToken === undefined
				? undefined
				: (update: ProgressUpdate) => {
						server
							.notification({ method: "notifications/progress", params: { progressToken, ...update } })
							.catch(() => {});
					};
		const args = (request.params.arguments ?? {}) as Record<string, unknown>;
		const limits = new RequestLimits(signal);
		try {
			const result = await exposed.call(request.params.name, args, onProgress, limits);
			// `execute` caps its own return.
			return request.params.name === "execute" ? result : capDirectResult(result);
		} finally {
			limits.close();
		}
	});

	exposed.onChanged(async () => {
		// A window can come or go without the client's list changing, and fetching the list again would only cost it.
		try {
			if (listed === undefined || JSON.stringify(await exposed.list()) === listed) return;
			await server.notification({ method: "notifications/tools/list_changed" });
		} catch {
			// the client may not be connected yet; the next tools/list picks it up
		}
	});

	const messages = new StdinMessages(config.maxMessageBytes, (id, bytes) => {
		const [size, limit] = [bytes, config.maxMessageBytes].map((count) => Math.round(count / 1024 / 1024));
		const message = `that request is ${size} MB and Gizmo takes ${limit} MB, so nothing ran`;
		log(message);
		if (id !== undefined) process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code: ErrorCode.InvalidRequest, message } })}\n`);
	});
	process.stdin.pipe(messages);
	// The SDK's own limit makes it stop reading for good, without a word to whoever is waiting.
	await server.connect(new StdioServerTransport(messages, process.stdout, { maxBufferSize: Infinity }));
	log(`MCP stdio transport ready (mode=${config.mode})`);
	return server;
}

/** How long a call from a bridge that is gone waits for its window. The plugin's next try is at most as far off as that bridge was away. */
const RECOVER_MS = 15_000;
const RECOVER_POLL_MS = 50;

/** Where a call goes. One whose window is on its way back waits for it, so a lost connection never looks like a tool that isn't there. */
async function findTarget(registry: SessionRegistry, name: string, given: Record<string, unknown>, limits?: CallLimits, asked?: AskedCall) {
	// The lowest open client may not be who it was sent to, unless that is client 1.
	const args = asked?.again && given.context === "client" ? { player: 1, ...given } : given;
	const recoverBy = Date.now() + RECOVER_MS;
	for (;;) {
		const exposed = registry.resolve(name);
		const { target, problem } = exposed?.session?.isOpen ? await routeFor(exposed.session, args, asked?.again ? undefined : limits?.signal) : {};
		if (target || problem) return { exposed, target, problem };
		const until = asked?.again ? recoverBy : registry.expectedBy(name);
		if (Date.now() >= until || (limits?.signal.aborted && !asked?.again)) return { exposed, target, problem };
		await new Promise((resolve) => setTimeout(resolve, RECOVER_POLL_MS));
	}
}

async function callLocal(
	registry: SessionRegistry,
	retries: RetryCache,
	name: string,
	args: Record<string, unknown>,
	onProgress?: (update: ProgressUpdate) => void,
	limits?: CallLimits,
	asked?: AskedCall,
): Promise<CallToolResult> {
	const { exposed, target, problem } = await findTarget(registry, name, args, limits, asked);
	if (!target && asked?.again) return errorResult(unsure(name, "Gizmo's bridge was lost, and Studio hasn't come back to the next one,"));
	if (!exposed) return errorResult(`No connected Studio window has a tool named "${name}", so nothing ran.`);

	const { session } = exposed;
	if (!session?.isOpen) {
		return errorResult(
			`"${exposed.placeName}" is not connected, so ${exposed.tool.name} can't run. ` +
				"Open that place in Roblox Studio with the Gizmo plugin enabled.",
		);
	}
	if (!target) return errorResult(problem ?? "nowhere to run that");
	const conditional = target === session && supportsRevisions(exposed.tool);
	const { ifRevision, ...readArgs } = args;
	const cacheKey = conditional && ifRevision !== undefined ? undefined : retryKeyFor(exposed, args);
	if (cacheKey) {
		const cached = retries.get(cacheKey);
		if (cached) {
			log(`returning the cached result for ${exposed.tool.name} (${String(args[RETRY_KEY])})`);
			return cached;
		}
	}

	try {
		const reply = await callWithLibs(session, target, exposed.tool.name, conditional ? readArgs : args, onProgress, limits, asked && { ...asked, here: registry.windowNamed(name.split("__")[0]!) === target });
		const settled = await settle(await awaitPeers(registry, session, reply));
		const result = withRevisionNotice(
			conditional ? validateRead(exposed, readArgs, ifRevision, settled) : settled,
			session,
		);
		// Only a real reply is cached � a timeout is exactly what's worth retrying.
		if (cacheKey) retries.set(cacheKey, result);
		return result;
	} catch (err) {
		return errorResult((err as Error).message);
	}
}

/**
 * A plugin from before test/start hands back before Studio has launched anything, and asks for the wait
 * here. A current one starts and awaits its playtest itself.
 */
async function awaitPeers(registry: SessionRegistry, session: Session, reply: ToolResult): Promise<ToolResult> {
	if (reply.postProcess?.kind !== "awaitPeers") return reply;
	const { postProcess, ...rest } = reply;
	const players = typeof postProcess.players === "number" ? postProcess.players : 1;
	const test = session.test?.live ? session.test : registry.beginTest(session, false);
	test.expect(players);
	const { ready, reason } = await test.ready(players);
	if (!ready) rest.isError = true;
	const note = ready
		? `Server and ${players} client(s) are connected.`
		: `But ${reason}, so server and client calls may fail. Studio's output has any [Gizmo] warnings.`;
	// some clients join text blocks with nothing between them
	const last = rest.content[rest.content.length - 1];
	if (last?.type === "text") {
		return { ...rest, content: [...rest.content.slice(0, -1), { ...last, text: `${last.text} ${note}` }] };
	}
	return { ...rest, content: [...rest.content, { type: "text", text: note }] };
}

/**
 * Notes the new revision whenever the place moves, whether this call moved it or something
 * else did — either way, paths read before it may be stale. A plugin that never reports a
 * revision never sees this.
 */
function withRevisionNotice(result: ToolResult, session: Session): ToolResult {
	const { revision } = session;
	if (revision === undefined || revision === session.reportedRevision) return result;

	session.reportedRevision = revision;
	return {
		...result,
		content: [
			...result.content,
			{ type: "text", text: `[the place changed — now at revision ${revision}; earlier reads may be stale]` },
		],
	};
}


function advertise(exposed: ExposedTool): Tool {
	const { tool } = exposed;
	// Connection state stays out of the listing: clients cache it as a byte prefix, and a call to a
	// closed place already says so.
	const advertised: Tool = {
		name: exposed.exposedName,
		description: tool.description,
		inputSchema: withRetryKey(tool) as Tool["inputSchema"],
	};

	if (EAGER_TOOLS.has(tool.name)) advertised._meta = { "anthropic/alwaysLoad": true };
	if (tool.outputSchema) advertised.outputSchema = tool.outputSchema as Tool["outputSchema"];
	if (tool.example) (advertised as Tool & { example?: string }).example = tool.example;

	const annotations = toAnnotations(tool.tags);
	if (annotations) advertised.annotations = annotations;
	return advertised;
}

const REVISION_READS = new Set(["get_tree", "search_scripts", "count_lines", "lint_hotpaths"]);

function supportsRevisions(tool: ToolDefinition): boolean {
	return Boolean(tool.tags?.readOnly && tool.tags.idempotent && REVISION_READS.has(tool.name));
}

// Studio can change outside Gizmo. Validate the caller's cached text against a fresh read.
function validateRead(
	exposed: ExposedTool,
	args: Record<string, unknown>,
	previous: unknown,
	result: ToolResult,
): ToolResult {
	const [block] = result.content;
	if (result.isError || result.structuredContent || result.content.length !== 1 || block?.type !== "text") return result;
	if (block.text.length < 1024) return result;

	const keys = Object.keys(args).filter(key => key !== RETRY_KEY).sort();
	const query = keys.map(key => [key, args[key]]);
	const scope = [exposed.placeId, exposed.session?.sessionId, exposed.tool.name, query];
	const revision = createHash("sha256").update(JSON.stringify(scope)).update(block.text).digest("base64url").slice(0, 16);
	const text = previous === revision
		? `Unchanged (revision ${revision}). Omit ifRevision for the full result.`
		: `${block.text}\n[revision ${revision}]`;
	return { ...result, content: [{ type: "text", text }] };
}

/** An idempotent tool gets a retryKey argument for free — the server does the deduping. */
function withRetryKey(tool: ToolDefinition): Record<string, unknown> {
	if (!tool.tags?.idempotent) return tool.inputSchema;

	const properties = (tool.inputSchema.properties ?? {}) as Record<string, unknown>;
	const extras: Record<string, unknown> = { [RETRY_KEY]: { type: "string", description: RETRY_KEY_DESCRIPTION } };
	if (supportsRevisions(tool)) {
		extras.ifRevision = { type: "string", description: "Prior result revision. Recheck and return only a notice if unchanged." };
	}
	return { ...tool.inputSchema, properties: { ...properties, ...extras } };
}

function retryKeyFor(exposed: ExposedTool, args: Record<string, unknown>): string | undefined {
	if (!exposed.tool.tags?.idempotent) return undefined;

	const key = args[RETRY_KEY];
	if (typeof key !== "string" || key.length === 0) return undefined;
	return `${exposed.session?.sessionId}:${exposed.tool.name}:${key}`;
}

/** Our tag names drop MCP's "Hint" suffix; this puts it back on the way out. */
function toAnnotations(tags: ToolDefinition["tags"]): ToolAnnotations | undefined {
	if (!tags) return undefined;

	const annotations: ToolAnnotations = {};
	if (tags.title !== undefined) annotations.title = tags.title;
	if (tags.readOnly !== undefined) annotations.readOnlyHint = tags.readOnly;
	if (tags.destructive !== undefined) annotations.destructiveHint = tags.destructive;
	if (tags.idempotent !== undefined) annotations.idempotentHint = tags.idempotent;
	if (tags.external !== undefined) annotations.openWorldHint = tags.external;
	// `internal` is ours; MCP has no equivalent and these tools are never advertised anyway.
	return Object.keys(annotations).length > 0 ? annotations : undefined;
}

export function capDirectResult(result: CallToolResult): CallToolResult {
	if (result.structuredContent) {
		const data = JSON.stringify(result.structuredContent);
		if (data.length <= DEFAULT_MAX_RETURN_CHARS) return result;
		// Half a data object is no use as data, so an oversized one goes back as clipped text.
		const { structuredContent: _data, ...rest } = result;
		const others = (result.content ?? []).filter((block) => block.type !== "text" || block.text !== data);
		return capDirectResult({ ...rest, content: [{ type: "text", text: data }, ...others] });
	}
	let changed = false;
	const content = (result.content ?? []).map((block) => {
		if (block.type !== "text" || block.text.length <= DEFAULT_MAX_RETURN_CHARS) return block;
		changed = true;
		return { ...block, text: defaultSpillStore.cap(block.text) };
	});
	return changed ? { ...result, content } : result;
}

function errorResult(text: string): CallToolResult {
	return { content: [{ type: "text", text }], isError: true };
}
