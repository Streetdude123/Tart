import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.GIZMO_HOME = mkdtempSync(join(tmpdir(), "gizmo-ledger-"));
const { readLedger, writeLedger } = await import("./ledger.js");

test("a write says whether the key was there, so a clear of a misspelled path shows", () => {
	assert.equal(writeLedger("1", "A.Shop", { status: "applied" }).existed, false);
	assert.equal(writeLedger("1", "A.Shpo", null).existed, false);
	assert.deepEqual(Object.keys(readLedger("1")), ["A.Shop"]);
	assert.deepEqual(writeLedger("1", "A.Shop", null), { entries: {}, existed: true });
});
