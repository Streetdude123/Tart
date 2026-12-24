// live/undo.mjs end to end, against a simulated Studio whose undo history follows Roblox's docs.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sandbox } from "./harness.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url)).replace(/\\/g, "/").replace(/\/$/, "");
const skip = spawnSync("lune", ["--version"]).status === 0 ? false : "lune isn't installed";

// The sim can't mount a story, has no second plugin, and has no frames worth timing.
const CHECKS = ["facts", "step", "read", "rollback", "waited", "overlap", "redo", "late", "try-scripts"];

async function undoChecks(t, broken) {
	const box = await sandbox();
	const token = randomBytes(32).toString("hex");
	writeFileSync(join(box.home, "token"), token);
	const setup = { root, port: String(box.port), token, sockets: true, patience: 20, broken, windows: [{ name: "TartLiveFixture.rbxl", placeId: 0 }] };
	const studio = spawn("lune", ["run", "tests/sim/Studio", JSON.stringify(setup)], { cwd: root });
	const checks = spawn(process.execPath, [join(root, "server/scripts/live/undo.mjs"), "--port", String(box.port), "--home", box.home, "--only", CHECKS.map((name) => `undo-${name}`).join(",")]);
	t.after(() => {
		studio.kill();
		checks.kill();
		box.remove();
	});
	let output = "";
	for (const stream of [checks.stdout, checks.stderr, studio.stderr]) stream.on("data", (chunk) => (output += chunk));
	await new Promise((resolve) => checks.once("close", resolve));
	return { output, results: Object.fromEntries([...output.matchAll(/^(pass|FAIL) {2}(undo-[\w-]+)/gm)].map(([, status, name]) => [name, status])) };
}

test("the undo checks pass where the history works as documented", { skip }, async (t) => {
	const { output, results } = await undoChecks(t);
	assert.deepEqual(results, Object.fromEntries(CHECKS.map((name) => [`undo-${name}`, "pass"])), output);
});

test("the undo checks notice a history that keeps a step for a read", { skip }, async (t) => {
	const { output, results } = await undoChecks(t, ["empty recordings leave a step"]);
	assert.equal(results["undo-facts"], "FAIL", output);
	assert.match(output, /CHANGE +emptyLeavesStep: true, not false -> reads would fill/);
	assert.equal(results["undo-read"], "FAIL", output);
});
