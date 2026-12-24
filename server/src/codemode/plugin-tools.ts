import { readFileSync } from "node:fs";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { extendPlaytestTool } from "../playtest-run.js";
import type { ToolDefinition } from "../protocol.js";
import { liveQueryTool } from "../query.js";

const SNAPSHOT = new URL("../../plugin-tools.json", import.meta.url);

/**
 * The tools the plugin in this checkout registers, known before any Studio connects. What an agent
 * loads up front is built from these and never from the live list, so its bytes can't change when a
 * window opens, a playtest starts or an older plugin attaches. Live calls always use the live list.
 */
export const pluginTools: readonly Tool[] = (JSON.parse(readFileSync(SNAPSHOT, "utf8")) as ToolDefinition[])
	.filter((definition) => !definition.tags?.internal)
	.map(({ name, description, inputSchema, example }) => {
		const tool = { name, description, inputSchema, ...(example ? { example } : {}) } as Tool;
		return name === "playtest" ? extendPlaytestTool(tool) : tool;
	})
	.concat(liveQueryTool("query"))
	.sort((a, b) => a.name.localeCompare(b.name));

const names: ReadonlySet<string> = new Set(pluginTools.map((tool) => tool.name));

export function isPluginTool(name: string): boolean {
	return names.has(name);
}
