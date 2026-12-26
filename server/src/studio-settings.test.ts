import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const home = (process.env.TART_HOME = mkdtempSync(join(tmpdir(), "tart-borrowed-")));
const { BORROWED, borrowed } = await import("./studio-settings.js");

test("a note that can't be deleted, as when a virus scanner has it open, goes at a later try", ({ mock: { timers } }) => {
	timers.enable({ apis: ["setTimeout"] });
	const path = join(home, BORROWED);
	borrowed.take("lag", 10);
	const note = readFileSync(path);
	borrowed.giveBack("lag");
	// A folder can't be deleted as a file on any system.
	rmSync(path);
	mkdirSync(path);
	timers.tick(borrowed.savedWithinMs);
	rmSync(path, { recursive: true });
	writeFileSync(path, note);
	timers.tick(borrowed.savedWithinMs);
	assert.deepEqual(borrowed.read(), {});
});
