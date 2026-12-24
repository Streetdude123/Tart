import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const home = mkdtempSync(join(tmpdir(), "gizmo-capture-"));
process.env.GIZMO_HOME = home;
process.env.LOCALAPPDATA = home;
after(() => rmSync(home, { recursive: true, force: true }));
const { captureStudioFrame, stitchContactSheet } = await import("./capture.js");
const { encodePng, Surface } = await import("./image.js");

test("frames become one JPEG, on disk and in the reply, naming any view that never came", async () => {
	const pixels = Buffer.alloc(64 * 36 * 4, 90);
	const part = { batchId: "b1", angle: "front", width: 64, height: 36, pixels: pixels.toString("base64") };
	assert.equal(captureStudioFrame(part), "ok:");
	const { text, png, mimeType } = stitchContactSheet({ batchId: "b1", angles: ["front", "back"], maxSide: 2048, name: "shot" });
	assert.equal(mimeType, "image/jpeg");
	assert.match(text, /64x36.*missing views: back/);
	assert.deepEqual(readFileSync(join(home, "views", "shot.jpg")), png);
	assert.equal(png?.readUInt16BE(0), 0xffd8);
	assert.match(stitchContactSheet({ batchId: "b1", angles: ["front"] }).text, /no frames/);
});

test("a picture Studio wrote to disk is found by when it was taken, and never mistaken for another process's", () => {
	const folder = join(home, "Roblox", "tmp-capture-storage");
	mkdirSync(folder, { recursive: true });
	const write = (name: string, at: number, width: number) => {
		writeFileSync(join(folder, name), encodePng(new Surface(width, 9)));
		utimesSync(join(folder, name), at / 1000, at / 1000);
	};
	write("wob-812000001", 1_000_000, 11);
	write("wob-812000002", 1_000_300, 12);
	const ask = (more: object) => captureStudioFrame({ batchId: "b2", angle: "iso", asked: 1_000_100, ready: 1_000_320, ...more });
	const width = () => /(\d+)x9/.exec(stitchContactSheet({ batchId: "b2", angles: ["iso"], maxSide: 2048, plain: true }).text)?.[1];

	assert.equal(ask({}), "ok:812");
	assert.equal(width(), "12");
	write("wob-9044000001", 1_000_310, 13);
	assert.equal(ask({}), "again");
	assert.equal(ask({ process: "812" }), "ok:812");
	assert.equal(width(), "12");
	assert.match(ask({ asked: 1_000_400, ready: 1_000_700 }), /left no file/);
});
