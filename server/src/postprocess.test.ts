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

test("a model rur-native can't draw is an error, and the plugin is then asked to describe the elements", async () => {
	const { drawsModels } = await import("./rur.js");
	// Not a renderer: node refuses its arguments.
	process.env.RUR_NATIVE_BIN = process.execPath;
	assert.equal(drawsModels(), true);
	const reply = await settle({ content: [], postProcess: { kind: "ui", rbxm: "AAAA", width: 10, height: 10 } });
	assert.equal(reply.isError, true);
	assert.match(JSON.stringify(reply.content), /run this again and Gizmo draws it itself/);
	assert.equal(drawsModels(), false);
	const drawn = await settle({ content: [], postProcess: { kind: "ui", name: "own", nodes: [], width: 10, height: 10 } });
	assert.equal(drawn.isError, undefined);
});
