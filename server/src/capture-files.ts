import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type Frame, fileFrame } from "./capture-pixels.js";
import { decodePng } from "./image.js";

// CaptureService gives scripts no pixels in a running client, but Studio writes each picture here as a PNG first.
const folder = join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "Roblox", "tmp-capture-storage");
// Named after the Studio process that took it, then that process's count of them.
const PICTURE = /^wob-(\d+)\d{6}$/;
const CLOCK_SLACK_MS = 2;

const fail = (why: string) => `[capture_frame failed: ${why}]`;

/**
 * Files the picture Studio wrote between `asked` and `ready`, and answers `ok:<process>`. A plugin can't know its own
 * process, so when several took one at once and it names none, nobody can tell whose is whose and it hears `again`.
 */
export function receiveFile(directive: Record<string, unknown>): string {
	const asked = Number(directive.asked);
	const ready = Number(directive.ready);
	let names: string[];
	try {
		names = readdirSync(folder);
	} catch (err) {
		return fail(`Studio's picture folder can't be read: ${(err as Error).message}`);
	}
	const written = new Map<string, { path: string; at: number }>();
	for (const name of names) {
		const process = PICTURE.exec(name)?.[1];
		if (!process || (directive.process !== undefined && process !== String(directive.process))) continue;
		const path = join(folder, name);
		const at = statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0;
		if (at < asked - CLOCK_SLACK_MS || at > ready + CLOCK_SLACK_MS || at < (written.get(process)?.at ?? 0)) continue;
		written.set(process, { path, at });
	}
	if (written.size > 1) return "again";
	const [found] = written;
	if (!found) return fail(`Studio took a picture and left no file in ${folder}`);
	let picture: Frame | undefined;
	try {
		const image = decodePng(readFileSync(found[1].path));
		picture = image && { width: image.width, height: image.height, pixels: Buffer.from(image.pixels.buffer) };
	} catch (err) {
		return fail((err as Error).message);
	}
	if (!picture) return fail("Studio's picture isn't a PNG this can read");
	fileFrame(String(directive.batchId), String(directive.angle), picture);
	return `ok:${found[0]}`;
}
