// Why a Studio that was started never connects, by its own log. That one is ready, only its plugin's connection says.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { isTestOf, wasToldToOpen } from "./processes.js";

/** Between a process being asked for and the time in its log's name, which is in whole seconds. */
const SLACK_MS = 5_000;

export type Trouble = "updating" | "signed out";

function startedAt(name: string): number {
	const [, ...parts] = /_(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z_Studio_.*_last\.log$/.exec(name) ?? [];
	const [year, month, day, hour, minute, second] = parts.map(Number);
	return year ? Date.UTC(year, month! - 1, day, hour, minute, second) : 0;
}

function troubleIn(log: string): Trouble | undefined {
	if (log.includes("About to exit application due to update")) return "updating";
	const last = (...lines: string[]) => Math.max(...lines.map((line) => log.lastIndexOf(line)));
	// Someone may sign in on the page it shows.
	return last("login [end][failure]", "show login dialog [start]") > last("login [end][success]") ? "signed out" : undefined;
}

/** What keeps the Studio that was started with `file` at `since` or later. */
export function whyNotReady(file: string, since: number, folder = join(process.env.LOCALAPPDATA ?? "", "Roblox", "logs")): Trouble | undefined {
	if (!existsSync(folder)) return undefined;
	const names = readdirSync(folder).filter((name) => startedAt(name) >= since - SLACK_MS).sort((a, b) => startedAt(b) - startedAt(a));
	for (const name of names) {
		const log = readFileSync(join(folder, name), "utf8");
		const command = /^Command line:\r?\n(.*)$/m.exec(log)?.[1];
		if (command && isTestOf(command, file) === undefined && wasToldToOpen(command.trim(), file)) return troubleIn(log);
	}
	return undefined;
}
