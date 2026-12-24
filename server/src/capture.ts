import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { receiveFile } from "./capture-files.js";
import { type Frame, receiveFrame, stitchTiles, takeFrames, TILE_FORMATS } from "./capture-pixels.js";
import { config, log } from "./config.js";
import type { Surface } from "./image.js";
import { encodeJpeg } from "./jpeg.js";

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

function viewsDir(): string {
	const dir = resolve(config.stateDir, "views");
	mkdirSync(dir, { recursive: true });
	return dir;
}

function safeSegment(raw: unknown, fallback: string): string {
	const s = typeof raw === "string" ? raw.trim() : "";
	return SAFE_ID.test(s) ? s : fallback;
}

/** How the plugin should hand frames over. */
export const captureMethod = TILE_FORMATS;

export function captureStudioFrame(directive: Record<string, unknown>): string {
	return directive.asked === undefined ? receiveFrame(directive) : receiveFile(directive);
}

export function stitchContactSheet(directive: Record<string, unknown>): { text: string; png?: Buffer; mimeType?: string; surface?: Surface } {
	const batchId = String(directive.batchId);
	const angles = (Array.isArray(directive.angles) ? directive.angles : []).map(String);
	const maxSide = typeof directive.maxSide === "number" ? Math.max(384, Math.min(Math.floor(directive.maxSide), 8000)) : 2048;
	const name = safeSegment(directive.name, `view-${safeSegment(batchId, String(Date.now()))}`);

	const frames = takeFrames(batchId);
	const tiles: { angle: string; frame: Frame }[] = [];
	const missing: string[] = [];
	for (const angle of angles) {
		const frame = frames.get(angle);
		if (frame) tiles.push({ angle, frame });
		else missing.push(angle);
	}
	if (tiles.length === 0) return { text: "[capture_view produced no frames — check that Roblox Studio is visible and not minimized]" };

	try {
		const sheet = stitchTiles(tiles, maxSide, directive.plain === true);
		const jpeg = encodeJpeg(sheet);
		const path = join(viewsDir(), `${name}.jpg`);
		writeFileSync(path, jpeg);
		const size = `${sheet.width}x${sheet.height}, ${Math.round(jpeg.length / 1024)} KB`;
		log(`wrote contact sheet ${path} (${size})`);
		const missingNote = missing.length > 0 ? ` [missing views: ${missing.join(", ")}]` : "";
		return { text: `[wrote ${path} (${size})]${missingNote}`, png: jpeg, mimeType: "image/jpeg", surface: sheet };
	} catch (err) {
		return { text: `[capture_view stitch failed: ${(err as Error).message}]` };
	}
}
