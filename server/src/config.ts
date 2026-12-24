import { homedir } from "node:os";
import { join } from "node:path";

const DEFAULT_PORT = 8791;
const DEFAULT_CALL_TIMEOUT_MS = 30_000;
const DEFAULT_CODE_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_CALL_MS = 15 * 60_000;
const DEFAULT_MAX_MESSAGE_MB = 64;
const DEFAULT_MAX_FRAME_MB = 8;

const stateDir = process.env.GIZMO_HOME ?? join(homedir(), ".gizmo");

function parseDisabledTools(raw: string | undefined): ReadonlySet<string> {
	if (!raw) return new Set();
	return new Set(
		raw
			.split(",")
			.map((name) => name.trim())
			.filter(Boolean),
	);
}

export type GizmoMode = "code" | "hybrid" | "classic";

function parseMode(raw: string | undefined): GizmoMode {
	if (raw === "classic" || raw === "hybrid") return raw;
	return "code";
}

export const config = {
	host: "127.0.0.1",
	port: Number(process.env.GIZMO_PORT) || DEFAULT_PORT,
	stateDir,
	tokenPath: join(stateDir, "token"),
	manifestPath: join(stateDir, "tools.json"),
	// Not bridge.pid: sessions from builds that wrote that file stop whichever bridge it names.
	autoDaemon: process.env.GIZMO_NO_DAEMON !== "1",
	callTimeoutMs: Number(process.env.GIZMO_TIMEOUT_MS) || DEFAULT_CALL_TIMEOUT_MS,
	codeTimeoutMs: Number(process.env.GIZMO_CODE_TIMEOUT_MS) || DEFAULT_CODE_TIMEOUT_MS,
	/** No call outlives this, however often it reports progress. */
	maxCallMs: Number(process.env.GIZMO_MAX_CALL_MS) || DEFAULT_MAX_CALL_MS,
	/** "code": 1-tool QuickJS sandbox; "hybrid": execute + direct core tools; "classic": all individual tools. */
	mode: parseMode(process.env.GIZMO_MODE),
	disabledTools: parseDisabledTools(process.env.GIZMO_DISABLED_TOOLS),
	/** One runaway GetDescendants dump shouldn't be able to wedge the server. */
	maxMessageBytes: (Number(process.env.GIZMO_MAX_MESSAGE_MB) || DEFAULT_MAX_MESSAGE_MB) * 1024 * 1024,
	/** A frame can arrive before its sender has shown a token. A plugin from before parts sends one per message. */
	maxFrameBytes: (Number(process.env.GIZMO_MAX_MESSAGE_MB) || DEFAULT_MAX_FRAME_MB) * 1024 * 1024,
	/**
	 * Off by default: a remembered place counts toward the namespacing rule, so listing
	 * closed places renames every tool as soon as the server has seen a second one.
	 */
	listOfflineTools: process.env.GIZMO_LIST_OFFLINE === "1",
};

/** stdout belongs to the MCP stdio transport, so every log line goes to stderr. */
export function log(...parts: unknown[]): void {
	console.error("[gizmo]", ...parts);
}
