import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

test("processes that start together on a new machine agree on one token", async (t) => {
	const home = mkdtempSync(join(tmpdir(), "gizmo-auth-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	// All of them go at the same moment, or the first is done before the last has started.
	const code = `const { loadOrCreateToken } = await import(${JSON.stringify(new URL("auth.js", import.meta.url).href)});
		while (Date.now() < ${Date.now() + 1_500});
		console.log(loadOrCreateToken());`;
	const run = () => promisify(execFile)(process.execPath, ["--input-type=module", "-e", code], { env: { ...process.env, GIZMO_HOME: join(home, "new") } });
	const tokens = (await Promise.all(Array.from({ length: 6 }, run))).map(({ stdout }) => stdout.trim());
	assert.equal(new Set(tokens).size, 1, tokens.join("\n"));
	assert.equal(tokens[0]!.length, 64);
	assert.deepEqual(readdirSync(join(home, "new")), ["token"]);
});
