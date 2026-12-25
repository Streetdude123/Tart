// Why a Studio that was started never connects, by its own log. That one is ready, only its plugin's connection says.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const samePath = (a, b) => a.replaceAll("\\", "/").toLowerCase() === b.replaceAll("\\", "/").toLowerCase();

/** Whether a Studio was told to open `file`: by a run, or by the installer once Studio has updated itself, which says it in JSON. */
export function wasToldToOpen(command, file) {
	const [, inJson] = /"localplacefile\\?":\s*\\?"(.+?)\\?"/i.exec(command) ?? [];
	return inJson ? samePath(inJson.replaceAll("\\\\", "\\"), file) : command.endsWith(`"${file}"`) || command.endsWith(` ${file}`);
}

/** Whether the server or a client of a playtest of `file` is meant. Undefined for a Studio that is neither. */
export function isTestOf(command, file) {
	const [, inQuotes, plain] = /-localProjectFile (?:"([^"]*)"|(\S+))/.exec(command) ?? [];
	return inQuotes ?? plain ? samePath(inQuotes ?? plain, file) : undefined;
}

const startedAt = (name) => {
	const [, year, month, day, hour, minute, second] = /_(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z_Studio_.*_last\.log$/.exec(name) ?? [];
	return year ? Date.UTC(year, month - 1, day, hour, minute, second) : 0;
};

/** "updating", "signed out", or undefined while the log says neither. */
export function troubleIn(log) {
	if (log.includes("About to exit application due to update")) return "updating";
	const last = (...lines) => Math.max(...lines.map((line) => log.lastIndexOf(line)));
	// Someone may sign in on the page it shows.
	return last("login [end][failure]", "show login dialog [start]") > last("login [end][success]") ? "signed out" : undefined;
}

/** What keeps the Studio that was started with `file` at `since` or later. */
export function whyNotReady(file, since, folder = join(process.env.LOCALAPPDATA, "Roblox", "logs")) {
	if (!existsSync(folder)) return undefined;
	const names = readdirSync(folder).filter((name) => startedAt(name) >= since).sort((a, b) => startedAt(b) - startedAt(a));
	for (const name of names) {
		const log = readFileSync(join(folder, name), "utf8");
		const command = /^Command line:\r?\n(.*)$/m.exec(log)?.[1];
		if (command && isTestOf(command, file) === undefined && wasToldToOpen(command.trim(), file)) return troubleIn(log);
	}
	return undefined;
}
