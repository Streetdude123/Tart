// Writes down every frame between Studio and the server, in the order the wiretap saw them.

import { mkdirSync, openSync, writeSync } from "node:fs";
import { dirname } from "node:path";

const TEXT_CHARS = 300;
/** Enough that no secret is cut in half within what is kept. */
const READ_BYTES = 4_000;

/** Without the token, and without the address that lets a playtest in. */
const withoutSecrets = (text) => text.replace(/("token"\s*:\s*")[^"]*/g, "$1...").replace(/\/playtest\/[^\s"]+/g, "/playtest/...");

export class Trace {
	#startedAt = performance.now();
	#file;

	constructor(path) {
		this.path = path;
		mkdirSync(dirname(path), { recursive: true });
		this.#file = openSync(path, "w");
		writeSync(this.#file, `seconds since ${new Date().toISOString()}, connection, direction, bytes, text up to ${TEXT_CHARS} characters\n`);
	}

	/** `way` is "->" for what Studio sends, "<-" for what the server does, and a word for anything else. */
	add(who, way, data = "", isBinary = false) {
		const text = isBinary ? "(binary)" : withoutSecrets(data.toString("utf8", 0, READ_BYTES)).slice(0, TEXT_CHARS).replace(/\s+/g, " ");
		const seconds = ((performance.now() - this.#startedAt) / 1000).toFixed(4);
		writeSync(this.#file, `${seconds.padStart(9)}  ${who.padEnd(14)}  ${way}  ${String(data.length).padStart(8)}  ${text}\n`);
	}
}
