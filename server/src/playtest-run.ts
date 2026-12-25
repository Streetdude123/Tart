import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import { hintIn, isErrorLine } from "./bridge/game-errors.js";
import { isReadyLine } from "./bridge/ready.js";
import type { ProgressUpdate } from "./bridge/session.js";
import { RequestLimits, cleanupLimits, type CallLimits } from "./limits.js";
import { compact } from "./query.js";
import { errorResult } from "./results.js";

export interface ToolCaller {
	call(
		name: string,
		args: Record<string, unknown>,
		onProgress?: (update: ProgressUpdate) => void,
		limits?: CallLimits,
	): Promise<CallToolResult>;
}

// Higher than run_luau's 10s because the character and game scripts are still loading.
const DEFAULT_RUN_TIMEOUT_SECONDS = 20;
const MAX_RUN_TIMEOUT_SECONDS = 60;

const RUN_EXTRA_PROPERTIES: Record<string, unknown> = {
	server: { type: "string", description: "Luau to run on server." },
	client: { type: "string", description: "Luau to run on client 1." },
	waitUntil: { type: "string", description: "Read-only Luau condition before server/client runs." },
	timeoutSeconds: {
		type: "number",
		description: `Limit for each of server and client. Defaults to ${DEFAULT_RUN_TIMEOUT_SECONDS}, max ${MAX_RUN_TIMEOUT_SECONDS}.`,
		minimum: 1,
		maximum: MAX_RUN_TIMEOUT_SECONDS,
	},
	format: { type: "string", enum: ["text", "json"], description: "json gives data.server and data.client." },
	logs: { type: "boolean", description: "Return server and client logs before stopping." },
};

const RUN_DESCRIPTION_SUFFIX =
	" action: run, which all arguments from server on are for, starts a playtest, runs the server then the client Luau, and stops cleanly in one call.";

export function extendPlaytestTool(tool: Tool): Tool {
	const schema = tool.inputSchema;
	const props = (schema.properties ?? {}) as Record<string, unknown>;
	const action = (props.action ?? {}) as Record<string, unknown>;
	return {
		...tool,
		description: (tool.description ?? "") + RUN_DESCRIPTION_SUFFIX,
		inputSchema: {
			...schema,
			properties: {
				...props,
				action: { ...action, enum: [...((action.enum as string[] | undefined) ?? []), "run"] },
				...RUN_EXTRA_PROPERTIES,
			} as Tool["inputSchema"]["properties"],
		},
	};
}

function textOf(result: CallToolResult): string {
	return result.content
		.filter((block): block is { type: "text"; text: string } => block.type === "text")
		.map((block) => block.text)
		.join("\n")
		.trim();
}

/** Without the lines on the game's errors, which the reply to the stop has for the whole test. */
function snippetText(result: CallToolResult): string {
	return textOf({ content: result.content.filter((block) => block.type !== "text" || !isErrorLine(block.text)) });
}

/** What a snippet gave, without what every one that worked has, and without the game's errors, which the notes have. */
function snippetData({ structuredContent, content }: CallToolResult): unknown {
	if (!structuredContent) return snippetText({ content });
	const { ok: _ok, gameErrors: _errors, logs, ...rest } = structuredContent;
	return Array.isArray(logs) && logs.length > 0 ? { ...rest, logs } : rest;
}

/** With `format: "json"` the reply also has what each side gave as data, under its name. */
export async function runPlaytestOnce(
	service: ToolCaller,
	playtestName: string,
	args: Record<string, unknown>,
	onProgress?: (update: ProgressUpdate) => void,
	limits: CallLimits = new RequestLimits(),
): Promise<CallToolResult> {
	const { server, client, waitUntil, logs, format, timeoutSeconds = DEFAULT_RUN_TIMEOUT_SECONDS, ...forStart } = args;
	if (server !== undefined && (typeof server !== "string" || !server)) {
		return errorResult("server must be a non-empty string");
	}
	if (client !== undefined && (typeof client !== "string" || !client)) {
		return errorResult("client must be a non-empty string");
	}
	if (waitUntil !== undefined && (typeof waitUntil !== "string" || !waitUntil)) {
		return errorResult("waitUntil must be a non-empty string");
	}
	if (logs !== undefined && typeof logs !== "boolean") {
		return errorResult("logs must be a boolean");
	}

	if (typeof timeoutSeconds !== "number" || !(timeoutSeconds >= 1 && timeoutSeconds <= MAX_RUN_TIMEOUT_SECONDS)) {
		return errorResult(`timeoutSeconds must be a number from 1 to ${MAX_RUN_TIMEOUT_SECONDS}`);
	}

	const prefix = playtestName.replace(/playtest$/, "");
	const startArgs = { ...compact(forStart), action: "start" };

	const cleanup = cleanupLimits(limits);
	const startResult = await service.call(playtestName, startArgs, onProgress, limits);
	const startText = textOf(startResult);
	// Checked before isError: these starts can leave a test open, while any other failed start opened none.
	if (startText.startsWith("Playtest started, but") || limits.signal.aborted) {
		const stopAfterFail = await service.call(playtestName, { action: "stop" }, onProgress, cleanup);
		return errorResult(`${startText}\n\n${textOf(stopAfterFail)}`);
	}
	if (startResult.isError) return startResult;

	const [noVariables] = /No variables: .*/.exec(startText) ?? [];
	const ready = startResult.content.flatMap((block) => (block.type === "text" && isReadyLine(block.text) ? [block.text] : []));
	const sections: string[] = noVariables ? [noVariables] : [];
	const data: Record<string, unknown> = {};
	const asked = format === undefined ? { timeoutSeconds } : { timeoutSeconds, format };
	let finishedSteps = 0;
	// Progress restarts the sandbox deadline, so a slow run still reaches the stop below.
	const reportStep = (message: string) => onProgress?.({ progress: ++finishedSteps, message });
	let hadError = false;
	let hint: string | undefined;
	const pictures: CallToolResult["content"] = [];
	const add = (label: string, result: CallToolResult) => {
		if (result.isError) hadError = true;
		hint ??= hintIn(result.content);
		pictures.push(...result.content.filter(({ type }) => type === "image"));
		sections.push(`${label}:\n${snippetText(result)}`);
		data[label] = snippetData(result);
	};
	let stopResult: CallToolResult;

	try {
		reportStep("playtest started");
		if (typeof server === "string") {
			const callArgs: Record<string, unknown> = { code: server, context: "server", ...asked };
			if (typeof waitUntil === "string") callArgs.waitUntil = waitUntil;
			const res = await service.call(prefix + "run_luau", callArgs, onProgress, limits);
			add("server", res);
			reportStep("server done");
		}
		if (typeof client === "string") {
			const callArgs: Record<string, unknown> = { code: client, context: "client", ...asked };
			if (typeof waitUntil === "string" && typeof server !== "string") callArgs.waitUntil = waitUntil;
			const res = await service.call(prefix + "run_luau", callArgs, onProgress, limits);
			add("client", res);
			reportStep("client done");
		}
		if (logs) {
			const [serverLogs, clientLogs] = await Promise.all([
				service.call(prefix + "get_logs", { context: "server" }, onProgress, limits),
				service.call(prefix + "get_logs", { context: "client" }, onProgress, limits),
			]);
			add("server_logs", serverLogs);
			add("client_logs", clientLogs);
		}
	} finally {
		stopResult = await service.call(playtestName, { action: "stop" }, onProgress, cleanup);
	}

	if (stopResult.isError) hadError = true;
	const ending =
		stopResult.isError || sections.length === 0
			? [textOf(stopResult)]
			: stopResult.content.flatMap((block) => (block.type === "text" && isErrorLine(block.text) ? [block.text] : []));
	ending.unshift(...ready);
	if (hint && !hintIn(stopResult.content)) ending.push(hint);
	const notes = noVariables ? [noVariables, ...ending] : ending;
	return {
		content: [{ type: "text", text: [...sections, ...ending].join("\n\n") }, ...pictures],
		...(format === "json" && !hadError ? { structuredContent: notes.length > 0 ? { ...data, notes } : data } : {}),
		...(hadError ? { isError: true } : {}),
	};
}
