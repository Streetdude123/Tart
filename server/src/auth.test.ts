import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

/** What each of some processes settles on when they all ask for a token at the same moment. */
async function tokensOf(home: string, count: number): Promise<string[]> {
	const code = `const { loadOrCreateToken } = await import(${JSON.stringify(new URL("./auth.js", import.meta.url).href)});
		process.once("message", (goAt) => {
			while (Date.now() < goAt);
			process.send(loadOrCreateToken(), () => process.disconnect());
		});
		process.send("ready");`;
	const children = Array.from({ length: count }, () => spawn(process.execPath, ["--input-type=module", "-e", code], { env: { ...process.env, TART_HOME: home }, stdio: ["ignore", "ignore", "ignore", "ipc"] }));
	await Promise.all(children.map((child) => once(child, "message")));
	const goAt = Date.now() + 50;
	return Promise.all(children.map(async (child) => {
		child.send(goAt);
		return ((await once(child, "message")) as [string])[0];
	}));
}

test("processes that start together share one token, and a broken file is replaced", async () => {
	const home = mkdtempSync(join(tmpdir(), "tart-token-"));
	try {
		for (const broken of [false, true]) {
			if (broken) writeFileSync(join(home, "token"), "short");
			const tokens = await tokensOf(home, broken ? 1 : 6);
			assert.equal(new Set(tokens).size, 1, tokens.join("\n"));
			assert.match(tokens[0]!, /^[0-9a-f]{64}$/);
		}
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});
