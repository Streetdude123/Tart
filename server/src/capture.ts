import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setImmediate as breathe } from "node:timers/promises";
import { findPictures, folder, keepPictures, type Found, type Taken } from "./capture-files.js";
import { blankSheet, drawPicture, gridOf, packOf } from "./capture-sheet.js";
import { config, log } from "./config.js";
import { decodePng, pngSize, type Surface } from "./image.js";
import { encodeJpeg } from "./jpeg.js";

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const STALE_MS = 120_000;
/** 1568 px is 56 vision patches of 28 px: two columns stay readable for 42% fewer tokens than 2048. */
const USUAL_SIDE = 1568;
const SIDE_FOR_MANY = 2048;
const MANY = 4;

interface Picture {
	name?: string;
	/** Seconds since the start of the call that took it. */
	at?: number;
	/** The test client it is of. */
	player?: number;
	png: Buffer;
}

interface Sheet {
	pictures: Picture[];
	missing: string[];
	notes: string[];
	touchedAt: number;
}

/** What was taken for each sheet so far. A timeline's is filled by every client that took pictures. */
const sheets = new Map<string, Sheet>();

function sheetOf(id: string): Sheet {
	const now = Date.now();
	for (const [other, { touchedAt }] of sheets) if (now - touchedAt > STALE_MS) sheets.delete(other);
	const sheet = sheets.get(id) ?? { pictures: [], missing: [], notes: [], touchedAt: now };
	sheet.touchedAt = now;
	sheets.set(id, sheet);
	return sheet;
}

const fail = (why: string) => `[capture failed: ${why}]`;
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** One picture is there. Says nothing of a failure, which the sheet will. */
export function receiveReady({ asked, ready }: Record<string, unknown>): string {
	try {
		if (typeof asked === "number" && typeof ready === "number") keepPictures({ asked, ready });
	} catch (err) {
		log(`a picture couldn't be kept: ${(err as Error).message}`);
	}
	return "ok";
}

/**
 * Puts pictures on a sheet, and answers `ok:<process>`. With no sheet named it only
 * finds out the process. `again` when that isn't clear.
 */
export function receivePictures(directive: Record<string, unknown>): string {
	const taken = list(directive.frames) as (Taken & { name?: string; at?: number })[];
	const sheet = typeof directive.batchId === "string" ? sheetOf(directive.batchId) : undefined;
	let found: Found | undefined;
	if (taken.length > 0) {
		let answer: Found | "again" | undefined;
		try {
			answer = findPictures(taken, directive.process === undefined ? undefined : String(directive.process));
		} catch (err) {
			return fail(`Studio's picture folder can't be read: ${(err as Error).message}`);
		}
		if (answer === "again") return answer;
		if (!answer) return fail(`Studio took a picture and left no file in ${folder}`);
		found = answer;
	}
	const done = `ok:${found?.process ?? ""}`;
	if (!sheet) return done;

	const player = typeof directive.player === "number" ? directive.player : undefined;
	sheet.notes.push(...list(directive.notes).map(String));
	taken.forEach(({ name, at }, index) => {
		const png = found?.pngs[index];
		if (png) sheet.pictures.push({ name, at, player, png });
		else sheet.missing.push(name ?? "one");
	});
	return done;
}

function safeSegment(raw: unknown, fallback: string): string {
	const segment = typeof raw === "string" ? raw.trim() : "";
	return SAFE_ID.test(segment) ? segment : fallback;
}

/** Times are when the frame was drawn, never when it was meant to be. */
function labelsOf(pictures: readonly Picture[]): string[] {
	const isSeveral = new Set(pictures.map(({ player }) => player)).size > 1;
	return pictures.map(({ name, at, player }) =>
		[isSeveral && (player === undefined ? "edit" : `client ${player}`), name, at !== undefined && `${Math.max(at, 0).toFixed(2)}s`].filter(Boolean).join(" "),
	);
}

/** One sheet of all the pictures taken for it. Undefined when there are none and nothing to say about it. */
export async function stitchContactSheet(directive: Record<string, unknown>): Promise<{ text: string; png?: Buffer; mimeType?: string; surface?: Surface } | undefined> {
	const id = String(directive.batchId);
	const taken = sheets.get(id);
	sheets.delete(id);
	if (!taken) return undefined;
	const { pictures, missing, notes } = taken;
	const said = [missing.length > 0 && `missing: ${missing.join(", ")}`, ...notes].filter(Boolean).join("; ");
	if (pictures.length === 0) return { text: `[no pictures: ${said}]` };

	pictures.sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
	const labels = labelsOf(pictures);
	const isPacked = directive.devices === true;
	const usual = pictures.length > MANY && !isPacked ? SIDE_FOR_MANY : USUAL_SIDE;
	const maxSide = typeof directive.maxSide === "number" ? Math.max(384, Math.min(Math.floor(directive.maxSide), 8000)) : usual;
	try {
		const sizes = pictures.map(({ png }) => pngSize(png) ?? { width: 16, height: 9 });
		const isTimed = pictures.some(({ at }) => at !== undefined);
		// A timed one is what a player sees, whose HUD a label would cover.
		const layout = isPacked ? packOf(sizes, maxSide) : gridOf(sizes, maxSide, isTimed ? "above" : directive.plain === true ? "none" : "over");
		const surface = blankSheet(layout);
		for (const [index, { png }] of pictures.entries()) {
			// Reading one takes longer than anything else here, and other calls are waiting on this thread.
			if (index > 0) await breathe();
			const picture = decodePng(png);
			if (!picture) throw new Error("Studio's picture isn't a PNG this can read");
			drawPicture(surface, picture, layout.places[index]!, labels[index]!);
		}
		const jpeg = encodeJpeg(surface);
		const views = resolve(config.stateDir, "views");
		mkdirSync(views, { recursive: true });
		const path = join(views, `${safeSegment(directive.name, `view-${safeSegment(id, String(Date.now()))}`)}.jpg`);
		writeFileSync(path, jpeg);
		log(`wrote ${path}`);
		const size = `${surface.width}x${surface.height}, ${Math.round(jpeg.length / 1024)} KB`;
		return { text: `[wrote ${path} (${size})]${said ? ` [${said}]` : ""}`, png: jpeg, mimeType: "image/jpeg", surface };
	} catch (err) {
		return { text: `[the sheet couldn't be made: ${(err as Error).message}]` };
	}
}
