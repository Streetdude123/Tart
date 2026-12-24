import * as zlib from "node:zlib";
import { GLYPH_HEIGHT, label, textWidth } from "./font.js";
import { Surface } from "./image.js";

// Studio takes its own viewport screenshot, scales it to the size it will have on the sheet and
// sends it here in parts, so no capture needs a platform tool, a permission or a file in between.

const MAX_FRAME_SIDE = 8192;
const STALE_MS = 120_000;

// Node 20 has no zstd, so the plugin is told whether it may use it.
const unzstd = (zlib as unknown as { zstdDecompressSync?: (data: Buffer, options: { maxOutputLength: number }) => Buffer }).zstdDecompressSync;
export const TILE_FORMATS = unzstd ? "tiles zstd" : "tiles";

export interface Frame {
	width: number;
	height: number;
	/** RGBA */
	pixels: Buffer;
}

interface PendingFrame {
	width: number;
	height: number;
	zstd: boolean;
	total: number;
	received: number;
	parts: Buffer[];
}

interface Batch {
	pending: Map<string, PendingFrame>;
	done: Map<string, Frame>;
	touchedAt: number;
}

const batches = new Map<string, Batch>();

function batchOf(id: string): Batch {
	const now = Date.now();
	for (const [other, batch] of batches) if (now - batch.touchedAt > STALE_MS) batches.delete(other);
	let batch = batches.get(id);
	if (!batch) batches.set(id, (batch = { pending: new Map(), done: new Map(), touchedAt: now }));
	batch.touchedAt = now;
	return batch;
}

/** Hands over a batch's finished frames, by view name, and forgets them. */
export function takeFrames(batchId: string): Map<string, Frame> {
	const frames = batches.get(batchId)?.done ?? new Map<string, Frame>();
	batches.delete(batchId);
	return frames;
}

/**
 * Adds one part of an RGBA frame. Tiles may be compressed and are cut at any byte (`offset` of
 * `total`); a plugin from before tiles sends plain whole-viewport pixels cut into rows (`row`).
 */
export function receiveFramePart(directive: Record<string, unknown>): string {
	const batch = batchOf(String(directive.batchId));
	const angle = String(directive.angle);
	const fail = (why: string) => {
		batch.pending.delete(angle);
		return `[capture_frame failed: ${why}]`;
	};

	const width = Number(directive.width);
	const height = Number(directive.height);
	for (const side of [width, height]) {
		if (!Number.isInteger(side) || side < 1 || side > MAX_FRAME_SIDE) return fail("bad frame size");
	}
	const rows = directive.row !== undefined;
	const zstd = directive.zstd === true;
	if (zstd && !unzstd) return fail("this Node can't read zstd");
	const size = width * height * 4;
	const total = rows ? size : Number(directive.total);
	const offset = rows ? Number(directive.row) * width * 4 : Number(directive.offset);

	if (offset === 0) batch.pending.set(angle, { width, height, zstd, total, received: 0, parts: [] });
	const frame = batch.pending.get(angle);
	const part = Buffer.from(typeof directive.pixels === "string" ? directive.pixels : "", "base64");
	const fits =
		frame && frame.width === width && frame.height === height && frame.total === total && offset === frame.received &&
		part.length > 0 && offset + part.length <= total && total <= size * 2;
	if (!fits) return fail("part missing or out of order");

	frame.parts.push(part);
	frame.received += part.length;
	if (frame.received < total) return "more";

	batch.pending.delete(angle);
	let pixels: Buffer = Buffer.concat(frame.parts);
	if (zstd) {
		try {
			pixels = unzstd!(pixels, { maxOutputLength: size });
		} catch (err) {
			return fail((err as Error).message);
		}
	}
	if (pixels.length !== size) return fail(`expected ${size} bytes, got ${pixels.length}`);
	batch.done.set(angle, { width, height, pixels });
	return "ok:";
}

/** Averages every source pixel under each output pixel, so thin detail survives the shrink. */
function drawScaled(sheet: Surface, source: Frame, left: number, top: number, width: number, height: number): void {
	const { pixels } = source;
	const spans = Array.from({ length: width + 1 }, (_, x) => Math.floor((x * source.width) / width));
	for (let y = 0; y < height; y++) {
		const y0 = Math.floor((y * source.height) / height);
		const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * source.height) / height));
		let to = ((top + y) * sheet.width + left) * 4;
		for (let x = 0; x < width; x++, to += 4) {
			const x0 = spans[x]!;
			const x1 = Math.max(x0 + 1, spans[x + 1]!);
			let r = 0;
			let g = 0;
			let b = 0;
			for (let sy = y0; sy < y1; sy++) {
				const end = (sy * source.width + x1) * 4;
				for (let from = (sy * source.width + x0) * 4; from < end; from += 4) {
					r += pixels[from]!;
					g += pixels[from + 1]!;
					b += pixels[from + 2]!;
				}
			}
			const count = (y1 - y0) * (x1 - x0);
			sheet.pixels[to] = r / count;
			sheet.pixels[to + 1] = g / count;
			sheet.pixels[to + 2] = b / count;
			sheet.pixels[to + 3] = 255;
		}
	}
}

function fill(sheet: Surface, left: number, top: number, width: number, height: number, color: [number, number, number], alpha: number): void {
	for (let y = top; y < top + height; y++) {
		for (let x = left; x < left + width; x++) sheet.blend(x, y, ...color, alpha);
	}
}

/**
 * One column for a single view, two for up to four, three past that, never upscaled past the first
 * frame. The plugin sizes its tiles by the same rule. `plain` leaves the picture unmarked.
 */
export function stitchTiles(tiles: { angle: string; frame: Frame }[], maxSide: number, plain = false): Surface {
	const first = tiles[0]?.frame;
	if (!first) throw new Error("no tiles to stitch");
	const columns = tiles.length === 1 ? 1 : tiles.length <= 4 ? 2 : 3;
	const tileWidth = Math.min(first.width, Math.floor(maxSide / columns));
	const tileHeight = Math.max(1, Math.round(tileWidth * (first.height / first.width)));
	const sheet = new Surface(tileWidth * columns, tileHeight * Math.ceil(tiles.length / columns));
	fill(sheet, 0, 0, sheet.width, sheet.height, [24, 26, 30], 1);

	tiles.forEach(({ angle, frame }, index) => {
		const left = (index % columns) * tileWidth;
		const top = Math.floor(index / columns) * tileHeight;
		drawScaled(sheet, frame, left, top, tileWidth, tileHeight);
		if (plain) return;

		const border: [number, number, number] = [70, 76, 88];
		fill(sheet, left, top, tileWidth, 2, border, 1);
		fill(sheet, left, top + tileHeight - 2, tileWidth, 2, border, 1);
		fill(sheet, left, top, 2, tileHeight, border, 1);
		fill(sheet, left + tileWidth - 2, top, 2, tileHeight, border, 1);

		const scale = Math.max(2, Math.round((tileWidth * 0.022) / GLYPH_HEIGHT));
		const clip = { x: left, y: top, w: tileWidth, h: tileHeight };
		const plateWidth = Math.min(textWidth(angle, scale) + 14, tileWidth - 8);
		fill(sheet, left + 8, top + 8, plateWidth, GLYPH_HEIGHT * scale + 12, [15, 17, 22], 0.73);
		label(sheet, angle, left + 15, top + 14, scale, [255, 255, 255], 1, clip);
	});
	return sheet;
}
