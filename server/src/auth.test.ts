import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

/** The token a new process settles on, which it asks for at `goAt` like the others. */
function processOn(home: string, goAt: number): Promise<string> {
	const code = `const { loadOrCreateToken } = await import(${JSON.stringify(new URL("./auth.js", import.meta.url).href)});
		while (Date.now() < ${goAt});
		console.log(loadOrCreateToken());`;
	return new Promise((resolve) => {
		const child = spawn(process.execPath, ["--input-type=module", "-e", code], { env: { ...process.env, GIZMO_HOME: home } });
		let printed = "";
		child.stdout.on("data", (chunk) => (printed += chunk));
		child.on("close", () => resolve(printed.trim()));
	});
}

test("processes that start together share one token, and a broken file is replaced", async () => {
	const home = mkdtempSync(join(tmpdir(), "gizmo-token-"));
	try {
		for (const broken of [false, true]) {
			if (broken) writeFileSync(join(home, "token"), "short");
			const goAt = Date.now() + 1_500;
			const tokens = await Promise.all(Array.from({ length: broken ? 1 : 6 }, () => processOn(home, goAt)));
			assert.equal(new Set(tokens).size, 1, tokens.join("\n"));
			assert.match(tokens[0]!, /^[0-9a-f]{64}$/);
		}
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});
