import { linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { config, log } from "./config.js";

let token = "";

/** Reuses an existing token so restarting the server doesn't break a running plugin. */
export function loadOrCreateToken(): string {
	const existing = savedToken();
	if (existing !== undefined && existing.length >= 32) {
		token = existing;
		return token;
	}

	mkdirSync(dirname(config.tokenPath), { recursive: true });
	const draft = `${config.tokenPath}.${process.pid}`;
	writeFileSync(draft, randomBytes(32).toString("hex"), { mode: 0o600 });
	try {
		// Two processes can start at once, and whichever comes second has to take the first one's.
		linkSync(draft, config.tokenPath);
	} catch (err) {
		// Too short to use, or on a drive without hard links.
		if (existing !== undefined || (err as NodeJS.ErrnoException).code !== "EEXIST") renameSync(draft, config.tokenPath);
	}
	rmSync(draft, { force: true });
	log(`using a new auth token, in ${config.tokenPath}`);
	token = savedToken() ?? "";
	return token;
}

function savedToken(): string | undefined {
	try {
		return readFileSync(config.tokenPath, "utf8").trim();
	} catch {
		return undefined;
	}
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
