import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.GIZMO_HOME = mkdtempSync(join(tmpdir(), "gizmo-postprocess-"));
const { settle } = await import("./postprocess.js");

const upload = { name: "coin", file: "no-such-image-here", userId: 1 };

test("an upload that didn't happen is an error, so code that awaits it stops", async () => {
	const reply = await settle("upload_image", { content: [], job: upload });
	assert.equal(reply.isError, true);
	assert.match(JSON.stringify(reply.content), /render it first/);
});

test("a model rur-native can't draw is an error, and the plugin is then asked to describe the elements", async () => {
	const { drawsModels } = await import("./rur.js");
	// Not a renderer: node refuses its arguments.
	process.env.RUR_NATIVE_BIN = process.execPath;
	assert.equal(drawsModels(), true);
	const reply = await settle("screenshot_ui", { content: [], job: { rbxm: "AAAA", width: 10, height: 10 } });
	assert.equal(reply.isError, true);
	assert.match(JSON.stringify(reply.content), /run this again and Gizmo draws it itself/);
	assert.equal(drawsModels(), false);
	const drawn = await settle("screenshot_ui", { content: [], job: { name: "own", nodes: [], width: 10, height: 10 } });
	assert.equal(drawn.isError, undefined);
});
