import type { ProgressUpdate, Session } from "./bridge/session.js";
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
): Promise<ToolResult> {
	// run_timeline runs its assertion where it was called, and reads no libraries itself.
	if (name === "run_timeline" && typeof args.assertion === "string" && /\blib\b/.test(args.assertion)) {
		const { toShip, toDelete } = defaultLibStore.diffForSession(owner.placeId, target.shippedLibs);
		if (toShip || toDelete) await callWithLibs(owner, target, "run_luau", { code: "return nil", _quiet: true });
	}
	if (!TAKES_LIBS.has(name)) return target.call(name, args, onProgress);

	const diff = defaultLibStore.diffForSession(owner.placeId, target.shippedLibs);
	if (!diff.toShip && !diff.toDelete) return target.call(name, args, onProgress);

	const shipped = {
		...args,
		...(diff.toShip ? { _libs: diff.toShip } : {}),
		...(diff.toDelete ? { _libsDeleted: diff.toDelete } : {}),
	};
	const reply = await target.call(name, shipped, onProgress);
	// An older plugin's timeline_part ignores libraries, so that tool has to say it took them.
	const taken = name === "timeline_part" ? reply.structuredContent?.libsSynced === true : !reply.isError;
	if (taken) defaultLibStore.markShipped(target.shippedLibs, diff);
	return reply;
}
