import * as zlib from "node:zlib";
import { GLYPH_HEIGHT, label, textWidth } from "./font.js";
import { Surface } from "./image.js";

// Studio takes its own viewport screenshot, scales it to the size it will have on the sheet and
// sends it here. Where it can't hand over pixels, capture-files.ts reads the file it wrote.

const MAX_FRAME_SIDE = 8192;
const STALE_MS = 120_000;

// Node 20 has no zstd.
const unzstd = (zlib as unknown as { zstdDecompressSync?: (data: Buffer, options: { maxOutputLength: number }) => Buffer }).zstdDecompressSync;
/** Tells the plugin how to send its frames. */
export const TILE_FORMATS = unzstd ? "tiles zstd" : "tiles";

export interface Frame {
	width: number;
	height: number;
	/** RGBA */
	pixels: Buffer;
}

interface Batch {
	done: Map<string, Frame>;
	touchedAt: number;
}

const batches = new Map<string, Batch>();

function batchOf(id: string): Batch {
	const now = Date.now();
	for (const [other, batch] of batches) if (now - batch.touchedAt > STALE_MS) batches.delete(other);
	let batch = batches.get(id);
	if (!batch) batches.set(id, (batch = { done: new Map(), touchedAt: now }));
	batch.touchedAt = now;
	return batch;
}

/** Hands over a batch's finished frames, by view name, and forgets them. */
export function takeFrames(batchId: string): Map<string, Frame> {
	const frames = batches.get(batchId)?.done ?? new Map<string, Frame>();
	batches.delete(batchId);
	return frames;
}

export const fail = (why: string) => `[capture_frame failed: ${why}]`;

export function fileFrame(batchId: string, angle: string, frame: Frame): void {
	batchOf(batchId).done.set(angle, frame);
}

/** Files one RGBA frame. */
export function receiveFrame(directive: Record<string, unknown>): string {
	const width = Number(directive.width);
	const height = Number(directive.height);
	for (const side of [width, height]) {
		if (!Number.isInteger(side) || side < 1 || side > MAX_FRAME_SIDE) return fail("bad frame size");
	}
	const size = width * height * 4;
	let pixels: Buffer = Buffer.from(typeof directive.pixels === "string" ? directive.pixels : "", "base64");

	if (directive.zstd === true) {
		if (!unzstd) return fail("this Node can't read zstd");
		try {
			pixels = unzstd(pixels, { maxOutputLength: size });
		} catch (err) {
			return fail((err as Error).message);
		}
	}
	if (pixels.length !== size) return fail(`expected ${size} bytes, got ${pixels.length}`);
	fileFrame(String(directive.batchId), String(directive.angle), { width, height, pixels });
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

/** `w` and `h` take in the label above it and the gap beside it. */
interface Cell {
	angle: string;
	frame: Frame;
	width: number;
	height: number;
	w: number;
	h: number;
}
interface Placed extends Cell {
	x: number;
	y: number;
}

const GAP = 8;
const LABEL_HEIGHT = 22;

/**
 * Tiles of different shapes in a small rectangle, each under its label so that none of its UI is covered. A model sees
 * a sheet longer than `maxSide` shrunk, so there that costs as much as the pixels it would take to make up for it.
 */
export function packTiles(tiles: { angle: string; frame: Frame }[], maxSide: number): Surface {
	const side = tiles.length === 1 ? maxSide : Math.floor(maxSide / 2);
	const cells = tiles.map(({ angle, frame }): Cell => {
		const scale = Math.min(1, maxSide / Math.max(frame.width, frame.height), (side * 0.75) / Math.sqrt(frame.width * frame.height));
		const [width, height] = [Math.max(1, Math.floor(frame.width * scale)), Math.max(1, Math.floor(frame.height * scale))];
		return { angle, frame, width, height, w: width + GAP, h: height + LABEL_HEIGHT };
	});

	let best = { cost: Infinity, width: 0, height: 0, placed: [] as Placed[] };
	const place = (left: Cell[], placed: Placed[]): void => {
		const width = Math.max(GAP, ...placed.map((at) => at.x + at.w)) - GAP;
		const height = Math.max(0, ...placed.map((at) => at.y + at.h));
		const cost = width * height * Math.max(1, width / maxSide, height / maxSide) ** 2;
		if (cost >= best.cost) return;
		if (left.length === 0) {
			best = { cost, width, height, placed };
			return;
		}
		const corners = placed.length === 0 ? [{ x: 0, y: 0 }] : placed.flatMap((at) => [{ x: at.x + at.w, y: at.y }, { x: at.x, y: at.y + at.h }]);
		for (const cell of left) {
			for (const { x, y } of corners) {
				const isFree = placed.every((at) => x >= at.x + at.w || at.x >= x + cell.w || y >= at.y + at.h || at.y >= y + cell.h);
				if (isFree && x + cell.width <= maxSide) place(left.filter((other) => other !== cell), [...placed, { ...cell, x, y }]);
			}
		}
	};
	place(cells, []);

	const sheet = new Surface(best.width, best.height);
	fill(sheet, 0, 0, sheet.width, sheet.height, [24, 26, 30], 1);
	for (const { angle, frame, x, y, width, height } of best.placed) {
		drawScaled(sheet, frame, x, y + LABEL_HEIGHT, width, height);
		label(sheet, angle, x, y + 4, textWidth(angle, 2) <= width ? 2 : 1, [255, 255, 255], 1, { x, y, w: width, h: LABEL_HEIGHT });
	}
	return sheet;
}
