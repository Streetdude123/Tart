import { config } from "./config.js";
import type { ToolResult } from "./protocol.js";

const TTL_MS = 5 * 60_000;
const MAX_ENTRIES = 200;
/** As much as the largest reply the bridge takes, so each one still fits. */
const MAX_CHARS = config.maxMessageBytes;

interface Entry {
	result: ToolResult;
	chars: number;
	expiresAt: number;
}

/**
 * Remembers what a tool tagged `idempotent` returned for a given retryKey, so a call
 * Claude retries after a timeout returns the first answer instead of running the work
 * a second time. Only real plugin replies land here — a timeout or a dropped session
 * isn't cached, because those are exactly the calls worth retrying for real.
 */
export class RetryCache {
	private readonly entries = new Map<string, Entry>();
	private chars = 0;

	get(key: string): ToolResult | undefined {
		const entry = this.entries.get(key);
		if (!entry) return undefined;

		if (entry.expiresAt < Date.now()) {
			this.forget(key, entry);
			return undefined;
		}
		return entry.result;
	}

	set(key: string, result: ToolResult): void {
		const chars = JSON.stringify(result).length;
		const earlier = this.entries.get(key);
		if (earlier) this.forget(key, earlier);
		// The first is the oldest, so those that ran out go before any that didn't.
		for (const [oldest, entry] of this.entries) {
			const isFull = this.entries.size >= MAX_ENTRIES || this.chars + chars > MAX_CHARS;
			if (!isFull && entry.expiresAt >= Date.now()) break;
			this.forget(oldest, entry);
		}
		this.entries.set(key, { result, chars, expiresAt: Date.now() + TTL_MS });
		this.chars += chars;
	}

	private forget(key: string, { chars }: Entry): void {
		this.entries.delete(key);
		this.chars -= chars;
	}
}
