import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.GIZMO_HOME = mkdtempSync(join(tmpdir(), "gizmo-postprocess-"));
const { settle } = await import("./postprocess.js");

const upload = { kind: "upload", name: "coin", file: "no-such-image-here", userId: 1 };

test("an upload that didn't happen is an error, so code that awaits it stops", async () => {
	const reply = await settle({ content: [], postProcess: upload });
	assert.equal(reply.isError, true);
	assert.match(JSON.stringify(reply.content), /render it first/);
});

test("a snippet that ran is no error because its picture couldn't be finished", async () => {
	const reply = await settle({ content: [{ type: "text", text: "returned: 1" }], postProcess: { kind: "file", ext: "exe" } });
	assert.equal(reply.isError, undefined);
});
