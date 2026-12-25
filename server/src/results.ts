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
