import { execFile } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

const run = promisify(execFile);
const SAVED_WITHIN_MS = 2_000;
const KEY = "HKCU\\Software\\Roblox\\RobloxStudio";

/** What the person last chose under "break on errors" in Studio, which has no API to ask. Undefined when that can't be told. */
export type BreakMode = "never" | "other";

export const studioSettings = {
	async breakMode(): Promise<BreakMode | undefined> {
		// Studio keeps its settings elsewhere on a Mac, and nobody has checked under which name.
		if (process.platform !== "win32") return undefined;
		const answer = await run("reg", ["query", KEY, "/v", "BreakOnErrorMode"], { timeout: 3_000, windowsHide: true }).catch(() => undefined);
		const value = answer && /BreakOnErrorMode\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(answer.stdout)?.[1];
		return value === undefined ? undefined : parseInt(value, 16) === 0 ? "never" : "other";
	},
	/** Puts back the "never" the person chose once Studio has saved over it, which Studio itself doesn't notice. */
	async keepBreakMode(): Promise<void> {
		for (const deadline = Date.now() + SAVED_WITHIN_MS; (await studioSettings.breakMode()) !== "other"; await sleep(50)) {
			if (Date.now() > deadline) return;
		}
		await run("reg", ["add", KEY, "/v", "BreakOnErrorMode", "/t", "REG_DWORD", "/d", "0", "/f"], { timeout: 3_000, windowsHide: true }).catch(() => undefined);
	},
};
