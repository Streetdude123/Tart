import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { config, log } from "./config.js";

let token = "";

/** Reuses an existing token so restarting the server doesn't break a running plugin. */
const TOKEN_CHARS = 32;
/** Far longer than another process takes to write what it has just created. */
const HALF_WRITTEN_MS = 1_000;

function savedToken(): string | undefined {
	try {
		const saved = readFileSync(config.tokenPath, "utf8").trim();
		return saved.length >= TOKEN_CHARS ? saved : undefined;
	} catch {
		return undefined;
	}
}

/** Processes that start together all have to end up with the same one, so whoever creates the file decides. */
export function loadOrCreateToken(): string {
	const fresh = randomBytes(32).toString("hex");
	const saved = savedToken();
	if (saved) return (token = saved);
	mkdirSync(dirname(config.tokenPath), { recursive: true });
	try {
		writeFileSync(config.tokenPath, fresh, { mode: 0o600, flag: "wx" });
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
		const waiting = new Int32Array(new SharedArrayBuffer(4));
		for (const giveUpAt = Date.now() + HALF_WRITTEN_MS; Date.now() < giveUpAt; Atomics.wait(waiting, 0, 0, 5)) {
			const theirs = savedToken();
			if (theirs) return (token = theirs);
		}
		writeFileSync(config.tokenPath, fresh, { mode: 0o600 });
	}
	log(`wrote a new auth token to ${config.tokenPath}`);
	return (token = fresh);
}

export function currentToken(): string {
	return token;
}

export function isValidToken(candidate: unknown): boolean {
	if (typeof candidate !== "string") return false;
	// a token pasted into the panel often brings its trailing newline along
	const trimmed = candidate.trim();
	if (trimmed.length !== token.length) return false;
	return timingSafeEqual(Buffer.from(trimmed), Buffer.from(token));
}
