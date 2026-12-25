import { GLYPH_HEIGHT, label, textWidth } from "./font.js";
import { decodePng, Surface } from "./image.js";

type Size = { width: number; height: number };
type Color = [number, number, number];

/** Where one picture goes, and where its label does: over its corner, above it, or nowhere. */
export interface Place extends Size {
	x: number;
	y: number;
	label: "over" | "above" | "none";
}

export interface Layout extends Size {
	places: Place[];
}

const BACKGROUND: Color = [24, 26, 30];
const BORDER: Color = [70, 76, 88];
const PLATE: Color = [15, 17, 22];
const WHITE: Color = [255, 255, 255];
/** Between the pictures of a grid with labels above. */
export const GAP = 8;
export const LABEL_HEIGHT = 22;

/** Averages every source pixel under each output pixel, so thin detail survives the shrink. */
function drawScaled(sheet: Surface, source: Surface, { x: left, y: top, width, height }: Place): void {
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

function fill(sheet: Surface, left: number, top: number, width: number, height: number, color: Color, alpha: number): void {
	for (let y = top; y < top + height; y++) {
		for (let x = left; x < left + width; x++) sheet.blend(x, y, ...color, alpha);
	}
}

/** Its memory can be shared, so that several threads draw on it. */
export function blankSheet({ width, height }: Size): Surface {
	const sheet = new Surface(width, height, new SharedArrayBuffer(width * height * 4));
	new Uint32Array(sheet.pixels.buffer).fill(new Uint32Array(Uint8Array.of(...BACKGROUND, 255).buffer)[0]!);
	return sheet;
}

export function drawPicture(sheet: Surface, picture: Surface, place: Place, text: string): void {
	const { x, y, width, height } = place;
	drawScaled(sheet, picture, place);
	if (place.label === "above") {
		label(sheet, text, x, y - LABEL_HEIGHT + 4, textWidth(text, 2) <= width ? 2 : 1, WHITE, 1, { x, y: y - LABEL_HEIGHT, w: width, h: LABEL_HEIGHT });
	} else if (place.label === "over") {
		fill(sheet, x, y, width, 2, BORDER, 1);
		fill(sheet, x, y + height - 2, width, 2, BORDER, 1);
		fill(sheet, x, y, 2, height, BORDER, 1);
		fill(sheet, x + width - 2, y, 2, height, BORDER, 1);
		const scale = Math.max(2, Math.round((width * 0.022) / GLYPH_HEIGHT));
		fill(sheet, x + 8, y + 8, Math.min(textWidth(text, scale) + 14, width - 8), GLYPH_HEIGHT * scale + 12, PLATE, 0.73);
		label(sheet, text, x + 15, y + 14, scale, WHITE, 1, { x, y, w: width, h: height });
	}
}

/** A picture as Studio wrote it, and where on the sheet it goes. */
export interface Drawing {
	png: Uint8Array;
	place: Place;
	text: string;
}

export function drawAll(sheet: Surface, drawings: readonly Drawing[]): void {
	for (const { png, place, text } of drawings) {
		const picture = decodePng(Buffer.from(png.buffer, png.byteOffset, png.length));
		if (!picture) throw new Error("Studio's picture isn't a PNG this can read");
		drawPicture(sheet, picture, place, text);
	}
}

export const columnsFor = (count: number) => Math.ceil(Math.sqrt(count));

/**
 * As many columns as rows, or one more, so a sheet has the shape of the view and fits any side it's given: 24 pictures are
 * about 400 px wide each at 2048. Never larger than the first picture, whose shape every place has; one of another shape keeps
 * its own within that.
 */
export function gridOf(pictures: readonly Size[], maxSide: number, label: Place["label"]): Layout {
	const first = pictures[0]!;
	const columns = columnsFor(pictures.length);
	const [gap, above] = label === "above" ? [GAP, LABEL_HEIGHT] : [0, 0];
	const width = Math.max(1, Math.min(first.width, Math.floor(maxSide / columns) - gap));
	const height = Math.max(1, Math.round((width * first.height) / first.width));
	return {
		width: (width + gap) * columns - gap,
		height: (height + above) * Math.ceil(pictures.length / columns),
		places: pictures.map((picture, index) => {
			const scale = Math.min(width / picture.width, height / picture.height);
			return {
				x: (index % columns) * (width + gap),
				y: Math.floor(index / columns) * (height + above) + above,
				width: Math.max(1, Math.min(width, Math.round(picture.width * scale))),
				height: Math.max(1, Math.min(height, Math.round(picture.height * scale))),
				label,
			};
		}),
	};
}

/** `w` and `h` take in the label above it and the gap beside it. */
interface Cell extends Size {
	index: number;
	w: number;
	h: number;
}
interface Placed extends Cell {
	x: number;
	y: number;
}

/**
 * Pictures of different shapes in a small rectangle, each under its label so that none of its UI is covered. A model sees
 * a sheet longer than `maxSide` shrunk, so there that costs as much as the pixels it would take to make up for it.
 */
export function packOf(pictures: readonly Size[], maxSide: number): Layout {
	const side = pictures.length === 1 ? maxSide : Math.floor(maxSide / 2);
	const cells = pictures.map((picture, index): Cell => {
		const scale = Math.min(1, maxSide / Math.max(picture.width, picture.height), (side * 0.75) / Math.sqrt(picture.width * picture.height));
		const [width, height] = [Math.max(1, Math.floor(picture.width * scale)), Math.max(1, Math.floor(picture.height * scale))];
		return { index, width, height, w: width + GAP, h: height + LABEL_HEIGHT };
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
	return {
		width: best.width,
		height: best.height,
		places: best.placed.sort((a, b) => a.index - b.index).map(({ x, y, width, height }) => ({ x, y: y + LABEL_HEIGHT, width, height, label: "above" })),
	};
}
