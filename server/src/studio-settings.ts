import { execFile } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { config } from "./config.js";

const run = promisify(execFile);
const KEY = "Software\\Roblox\\RobloxStudio";
const NAME = "BreakOnErrorMode";
/**
 * What this process sees of the registry, and what Windows itself does. An app from the Store, the Claude desktop app
 * included, gives whatever it runs a copy of its own, and a value written there hides the real one from then on.
 */
const SCRIPT = `$ErrorActionPreference = 'SilentlyContinue'
$user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
(Get-ItemProperty 'HKCU:\\${KEY}').${NAME}
(Invoke-CimMethod -Namespace root/default -ClassName StdRegProv -MethodName GetDWORDValue -Arguments @{ hDefKey = [uint32]2147483651; sSubKeyName = "$user\\${KEY}"; sValueName = '${NAME}' }).uValue`;

/** What playtests borrowed of the person's Studio settings, by name, with what each was. Gone when there is nothing. */
export const BORROWED = "borrowed-settings.json";
const path = join(config.stateDir, BORROWED);
const returning = new Map<string, NodeJS.Timeout>();

function readBorrowed(): Record<string, unknown> {
	try {
		return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
	} catch {
		return {};
	}
}

function writeBorrowed(all: Record<string, unknown>): void {
	if (Object.keys(all).length > 0) writeFileSync(path, JSON.stringify(all));
	else rmSync(path, { force: true });
}

export const borrowed = {
	/** Studio saves a change a second after it, and only then is what was put back safe. */
	savedWithinMs: 3_000,
	read: readBorrowed,
	take(name: string, was: unknown): void {
		clearTimeout(returning.get(name));
		const all = readBorrowed();
		// One that wasn't put back yet is still what the person had.
		writeBorrowed({ ...all, [name]: all[name] ?? was });
	},
	giveBack(name: string): void {
		clearTimeout(returning.get(name));
		const saved = setTimeout(() => {
			try {
				const { [name]: _, ...rest } = readBorrowed();
				writeBorrowed(rest);
			} catch {
				// Something has the file open. The note can't stay, or the next window would undo what the person has chosen by then.
				borrowed.giveBack(name);
			}
		}, borrowed.savedWithinMs);
		returning.set(name, saved.unref());
	},
};

/** What the person last chose under "break on errors" in Studio, which has no API to ask. */
export type BreakMode = "never" | "other";

export const studioSettings = {
	/** Undefined when that can't be told. */
	async breakMode(): Promise<BreakMode | undefined> {
		// Studio keeps its settings elsewhere on a Mac, and nobody has checked under which name.
		if (process.platform !== "win32") return undefined;
		const answer = await run("powershell", ["-NoProfile", "-NonInteractive", "-Command", SCRIPT], { timeout: 5_000, windowsHide: true }).catch(() => undefined);
		const values = answer?.stdout.match(/\d+/g) ?? [];
		if (values.length === 0) return undefined;
		return values.every((value) => Number(value) === 0) ? "never" : "other";
	},
};
