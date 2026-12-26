import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

/** The words of a reply, without its pictures. */
export function textOf(content: readonly { type: string; text?: unknown }[]): string {
	return content.flatMap((block) => (block.type === "text" ? String(block.text) : [])).join("\n");
}

export function errorResult(text: string): CallToolResult {
	return { content: [{ type: "text", text }], isError: true };
}

export function dataResult(data: Record<string, unknown>): CallToolResult {
	return { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data };
}

/**
 * What run_luau says about its Luau, without what every one that worked has; undefined when it says more. The sandbox
 * runs a copy of its source, so it may use nothing from outside. No label is one of render.ts, which quotes a string that has those.
 */
export function snippetWords(data: Record<string, unknown>, stringify: (value: unknown) => string): string | undefined {
	const { ok, value, logs, note, truncated, ...rest } = data;
	if (ok !== true || !Array.isArray(logs) || Object.keys(rest).length > 0) return undefined;
	const said = [value === undefined ? "nil" : typeof value === "string" ? value : stringify(value)];
	if (note !== undefined) said.push("note: " + String(note));
	if (logs.length > 0) said.push("printed" + (truncated === true ? " (clipped)" : "") + ":", ...logs.map(String));
	return said.join("\n");
}
