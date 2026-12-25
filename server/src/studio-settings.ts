import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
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

export const BREAK_MODE_NOTE = "break-mode-is-ours";
const notePath = join(config.stateDir, BREAK_MODE_NOTE);

/** Which of Tart's changes to the break mode may still be saved as the person's choice. */
export const breakModeNote = {
	read(): string | undefined {
		try {
			return readFileSync(notePath, "utf8");
		} catch {
			return undefined;
		}
	},
	write: (): void => writeFileSync(notePath, randomUUID()),
	clear: (): void => rmSync(notePath, { force: true }),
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
