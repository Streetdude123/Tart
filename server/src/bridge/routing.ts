import type { Session } from "./session.js";

/**
 * Picks the DataModel a call belongs to.
 *
 * One Studio window is several live sessions once a playtest starts: the edit DataModel, the test
 * server, and one per test client. They all run the same plugin and know the same tools, so a tool
 * name doesn't say where it should run — the `context` argument does.
 */

export interface Routed {
	target?: Session;
	problem?: string;
}

const NO_PLAYTEST =
	"no playtest is running, so there's no live game to run this in. Start one with the playtest " +
	"tool, or use run_timeline, which starts and stops its own.";

/** Finds nothing, and no problem either, when the window's connection drops meanwhile. */
export async function routeFor(plugin: Session, args: Record<string, unknown>, signal?: AbortSignal): Promise<Routed> {
	const { context, player } = args;
	if (context === undefined || context === "plugin" || context === "edit") return { target: plugin };
	if (context !== "server" && context !== "client") return { problem: `context must be plugin, server or client — got "${String(context)}"` };

	const { test } = plugin;
	const found = test?.live ? await test.peer(context, typeof player === "number" ? player : undefined, signal) : undefined;
	if (!plugin.isOpen) return {};
	if (!test?.live || found === undefined) return { problem: NO_PLAYTEST };
	return typeof found === "string" ? { problem: found } : { target: found };
}

/** The edit session behind any session, which is where tool names and peers both live. */
export function ownerOf(session: Session, lookup: (id: string) => Session | undefined): Session | undefined {
	if (session.role === "plugin") return session;
	return session.linkId ? lookup(session.linkId) : undefined;
}
