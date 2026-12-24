import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { after, test } from "node:test";
import { TILE_FORMATS } from "./capture-pixels.js";

const home = mkdtempSync(join(tmpdir(), "gizmo-capture-"));
process.env.GIZMO_HOME = home;
after(() => rmSync(home, { recursive: true, force: true }));
const { captureMethod, captureStudioFrame, framePath, stitchContactSheet } = await import("./capture.js");

test("every view name gets its own safe file", () => {
	const names = ["iso", "chapel door", "tower door", "tower_door", "../../x", "a:b", "a?b", "\u5854"];
	const files = names.map((name) => basename(framePath("batch", name)));
	assert.equal(new Set(files).size, names.length);
	for (const file of files) assert.match(file, /^batch_[A-Za-z0-9_-]+\.png$/);
});

test("an older plugin is still asked for the pixels it knows how to send", () => {
	assert.equal(captureMethod({ kind: "capture_method" }), "pixels");
	assert.equal(captureMethod({ kind: "capture_method", tiles: true }), TILE_FORMATS);
});

test("frames become one JPEG, on disk and in the reply, naming any view that never came", async () => {
	const pixels = Buffer.alloc(64 * 36 * 4, 90);
	const part = { batchId: "b1", angle: "front", width: 64, height: 36, offset: 0, total: pixels.length, pixels: pixels.toString("base64") };
	assert.equal(await captureStudioFrame(part), "ok:");
	const { text, png, mimeType } = await stitchContactSheet({ batchId: "b1", angles: ["front", "back"], maxSide: 2048, name: "shot" });
	assert.equal(mimeType, "image/jpeg");
	assert.match(text, /64x36.*missing views: back/);
	assert.deepEqual(readFileSync(join(home, "views", "shot.jpg")), png);
	assert.equal(png?.readUInt16BE(0), 0xffd8);
	assert.match((await stitchContactSheet({ batchId: "b1", angles: ["front"] })).text, /no frames/);
});
