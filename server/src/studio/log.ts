// Why a Studio that was started never connects, by its own log. That one is ready, only its plugin's connection says.

import { closeSync, existsSync, fstatSync, openSync, readSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { robloxFolder } from "../config.js";
import { isTestOf, wasToldToOpen } from "./processes.js";

/** Between a process being asked for and the time in its log's name, which is in whole seconds. */
const SLACK_MS = 5_000;
/** The command line ends 1.3 kB into the longest of 948 logs. */
const HEAD_BYTES = 16 * 1024;

const UPDATING = "About to exit application due to update";
const SIGNED_IN = "login [end][success]";
/** Someone may still sign in on the page it shows. */
const NOT_SIGNED_IN = ["login [end][failure]", "show login dialog [start]"];
const LONGEST = Math.max(...[UPDATING, SIGNED_IN, ...NOT_SIGNED_IN].map(({ length }) => length));

export type Trouble = "updating" | "signed out";

function startedAt(name: string): number {
	const [, ...parts] = /_(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z_Studio_.*_last\.log$/.exec(name) ?? [];
	const [year, month, day, hour, minute, second] = parts.map(Number);
	return year ? Date.UTC(year, month! - 1, day, hour, minute, second) : 0;
}

function readFrom(path: string, start: number, most = Infinity): Buffer {
	const log = openSync(path, "r");
	try {
		const bytes = Buffer.alloc(Math.max(0, Math.min(fstatSync(log).size - start, most)));
		return bytes.subarray(0, readSync(log, bytes, 0, bytes.length, start));
	} finally {
		closeSync(log);
	}
}

/** The trouble one log tells of. A log grows to 24 MB and is looked at every second, so each look reads only what is new. */
function troubleIn(path: string): () => Trouble | undefined {
	let read = 0;
	let unread = "";
	let trouble: Trouble | undefined;
	return () => {
		const added = readFrom(path, read);
		read += added.length;
		const text = unread + added.toString("latin1");
		unread = text.slice(-(LONGEST - 1));
		const [failed, succeeded] = [Math.max(...NOT_SIGNED_IN.map((line) => text.lastIndexOf(line))), text.lastIndexOf(SIGNED_IN)];
		if (trouble === "updating" || text.includes(UPDATING)) trouble = "updating";
		else if (failed !== succeeded) trouble = failed > succeeded ? "signed out" : undefined;
		return trouble;
	};
}

/** Asks, as often as it's called, what keeps the Studio that was started with `file` at `since` or later. */
export function watchLog(file: string, since: number, folder = robloxFolder("logs")): () => Trouble | undefined {
	const others = new Set<string>();
	let its: { at: number; trouble: () => Trouble | undefined } | undefined;
	return () => {
		if (!existsSync(folder)) return undefined;
		const from = its ? its.at + 1 : since - SLACK_MS;
		const names = readdirSync(folder).filter((name) => !others.has(name) && startedAt(name) >= from).sort((a, b) => startedAt(b) - startedAt(a));
		for (const name of names) {
			const path = join(folder, name);
			const command = /^Command line:\r?\n(.*)\r?\n/m.exec(readFrom(path, 0, HEAD_BYTES).toString("utf8"))?.[1]?.trim();
			// It has only just begun.
			if (command === undefined) continue;
			if (isTestOf(command, file) === undefined && wasToldToOpen(command, file)) {
				its = { at: startedAt(name), trouble: troubleIn(path) };
				break;
			}
			others.add(name);
		}
		return its?.trouble();
	};
}
