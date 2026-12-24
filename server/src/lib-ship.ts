import type { ProgressUpdate, Session } from "./bridge/session.js";
import type { AskedCall } from "./bridge/calls.js";
import type { CallLimits } from "./limits.js";
import { defaultLibStore } from "./libs.js";
import type { ToolResult } from "./protocol.js";

/** Tools that read `_libs` off their own arguments. */
const TAKES_LIBS = new Set(["run_luau", "timeline_part"]);

/**
 * Every call into a DataModel goes through here, so `gizmo.lib` is there whichever way the call
 * came. Only what this session lacks is sent, and it counts as sent once the plugin took it.
 */
export async function callWithLibs(
	owner: Session,
	target: Session,
	name: string,
	args: Record<string, unknown>,
	onProgress?: (update: ProgressUpdate) => void,
	limits?: CallLimits,
	asked?: AskedCall,
): Promise<ToolResult> {
	const checksAssertion = name === "run_timeline" && args.assertion !== undefined;
	if (!TAKES_LIBS.has(name) && !checksAssertion) return target.call(name, args, onProgress, limits, asked);

	const diff = defaultLibStore.diffForSession(owner.placeId, target.shippedLibs);
	if (!diff.toShip && !diff.toDelete) return target.call(name, args, onProgress, limits, asked);
	if (checksAssertion) {
		// The assertion runs where run_timeline was called, which reads no libraries itself. One extra call per library change.
		await callWithLibs(owner, target, "run_luau", { code: "return nil", _quiet: true }, undefined, limits);
		return target.call(name, args, onProgress, limits, asked);
	}

	const shipped = {
		...args,
		...(diff.toShip ? { _libs: diff.toShip } : {}),
		...(diff.toDelete ? { _libsDeleted: diff.toDelete } : {}),
	};
	const { libsSynced, ...reply } = await target.call(name, shipped, onProgress, limits, asked);
	// An answer from before says nothing of what was sent along just now.
	if (!asked?.again && (libsSynced || olderPluginTook(name, reply))) defaultLibStore.markShipped(target.shippedLibs, diff);
	return reply;
}

/** Plugins from before every reply said so: timeline_part put it in its data, and run_luau only told by succeeding. */
function olderPluginTook(name: string, reply: ToolResult): boolean {
	return name === "timeline_part" ? reply.structuredContent?.libsSynced === true : !reply.isError;
}
