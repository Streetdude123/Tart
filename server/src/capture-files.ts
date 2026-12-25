import { readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Studio gives a plugin no pixels, but it writes each picture here as a PNG before it says the picture is ready.
export const folder = join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "Roblox", "tmp-capture-storage");
// Named after the Studio process that took it, then that process's count of them.
const PICTURE = /^wob-(\d+)\d{6}$/;
const CLOCK_SLACK_MS = 2;
/** Studio hears of a picture within this of its file being written, so one that fits no better may be another process's. */
const TELLING_MS = 20;

/** When a picture was asked for and ready, in Unix milliseconds. */
export interface Taken {
	asked: number;
	ready: number;
}

export interface Found {
	process: string;
	/** For each picture its file's bytes, or undefined for one that left none. */
	pngs: (Buffer | undefined)[];
}

interface Written {
	name: string;
	process: string;
	/** When, in Unix milliseconds. */
	at: number;
}

const KEPT_MS = 120_000;
/** What `keepPictures` read, by file name. */
const kept = new Map<string, Written & { png: Buffer; until: number }>();

const fits = ({ at }: Written, { asked, ready }: Taken) => at >= asked - CLOCK_SLACK_MS && at <= ready + CLOCK_SLACK_MS;

function inFolder(): Written[] {
	return readdirSync(folder).flatMap((name) => {
		const process = PICTURE.exec(name)?.[1];
		const at = process && statSync(join(folder, name), { throwIfNoEntry: false })?.mtimeMs;
		return process && at ? [{ name, process, at }] : [];
	});
}

/** Reads what may be this picture, of whichever process, before a Studio that starts can delete it. */
export function keepPictures(taken: Taken): void {
	const now = Date.now();
	for (const [name, { until }] of kept) if (until < now) kept.delete(name);
	for (const file of inFolder()) {
		// Names come again once the folder was emptied and Windows gives a process an old number.
		if (!fits(file, taken) || kept.get(file.name)?.at === file.at) continue;
		kept.set(file.name, { ...file, png: readFileSync(join(folder, file.name)), until: now + KEPT_MS });
	}
}

/**
 * Finds the files of pictures that one Studio process took. A plugin can't know its own process, so when it names none and
 * several took pictures at the same moments, nobody can tell whose are whose and this gives "again".
 */
export function findPictures(taken: readonly Taken[], own?: string): Found | "again" | undefined {
	const written = new Map<string, Written[]>();
	for (const file of new Map([...inFolder(), ...kept.values()].map((file) => [`${file.name} ${file.at}`, file])).values()) {
		if (own !== undefined && file.process !== own) continue;
		written.set(file.process, [...(written.get(file.process) ?? []), file]);
	}

	const candidates = [...written].map(([process, files]) => {
		const found = taken.map((one) => files.filter((file) => fits(file, one)).reduce<Written | undefined>((last, file) => (last && last.at > file.at ? last : file), undefined));
		const gaps = found.flatMap((file, index) => (file ? [taken[index]!.ready - file.at] : []));
		return { process, found, count: gaps.length, gap: Math.max(...gaps) };
	});
	const [best, next] = candidates.filter(({ count }) => count > 0).sort((a, b) => b.count - a.count || a.gap - b.gap);
	if (best && next?.count === best.count && next.gap - best.gap < TELLING_MS) return "again";
	return best && { process: best.process, pngs: best.found.map((file) => file && read(file)) };
}

function read({ name }: Written): Buffer | undefined {
	const png = kept.get(name)?.png;
	kept.delete(name);
	try {
		return png ?? readFileSync(join(folder, name));
	} catch {
		return undefined;
	}
}
