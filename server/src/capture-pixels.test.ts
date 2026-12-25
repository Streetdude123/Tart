import assert from "node:assert/strict";
import { test } from "node:test";
import * as zlib from "node:zlib";
import { type Frame, packTiles, receiveFrame, stitchTiles, takeFrames, TILE_FORMATS } from "./capture-pixels.js";

const failed = /^\[capture_frame failed/;

function solid(value: number, width = 400, height = 200): Frame {
	return { width, height, pixels: Buffer.alloc(width * height * 4, value) };
}

test("a tile arrives whole, compressed when Node can read it", () => {
	const pixels = Buffer.from(Array.from({ length: 20 * 10 * 4 }, (_, i) => i % 251));
	const compress = (zlib as unknown as { zstdCompressSync?: (data: Buffer) => Buffer }).zstdCompressSync;
	assert.equal(TILE_FORMATS, compress ? "tiles zstd" : "tiles");

	const send = (angle: string, wire: Buffer, zstd: boolean) =>
		receiveFrame({ batchId: "tiles", angle, width: 20, height: 10, zstd, pixels: wire.toString("base64") });
	assert.equal(send("raw", pixels, false), "ok:");
	assert.match(send("short", pixels.subarray(4), false), failed);
	assert.match(receiveFrame({ batchId: "tiles", angle: "huge", width: 99999, height: 10 }), failed);
	if (compress) {
		assert.equal(send("zstd", compress(pixels), true), "ok:");
		assert.match(send("bomb", compress(Buffer.alloc(1 << 24)), true), failed);
	}
	const frames = takeFrames("tiles");
	assert.deepEqual([...frames.keys()], compress ? ["raw", "zstd"] : ["raw"]);
	for (const frame of frames.values()) assert.deepEqual(frame.pixels, pixels);
});

test("tiles land in a grid that respects maxSide", () => {
	const tiles = [40, 120, 200].map((value) => ({ angle: `v${value}`, frame: solid(value) }));
	const sheet = stitchTiles(tiles, 600);
	assert.deepEqual([sheet.width, sheet.height], [600, 300]);
	const middle = (column: number, row: number) => sheet.pixels[((row * 150 + 100) * 600 + column * 300 + 150) * 4];
	assert.deepEqual([middle(0, 0), middle(1, 0), middle(0, 1), middle(1, 1)], [40, 120, 200, 24]);
});

test("a plain sheet is the picture alone, with no border or label over it", () => {
	const marked = (plain: boolean) => stitchTiles([{ angle: "player", frame: solid(200) }], 400, plain).pixels.some((v) => v !== 200 && v !== 255);
	assert.equal(marked(true), false);
	assert.equal(marked(false), true);
});

test("devices share a sheet at one scale each, whole, side by side and with their labels beside the picture", () => {
	const tiles = [solid(40, 1576, 560), solid(120, 735, 413), solid(200, 413, 735)].map((frame, index) => ({ angle: `device ${index}`, frame }));
	const sheet = packTiles(tiles, 1568);
	const count = (value: number) => {
		let found = 0;
		for (let at = 0; at < sheet.pixels.length; at += 4) if (sheet.pixels[at] === value) found++;
		return found;
	};
	assert.deepEqual([count(120), count(200)], [735 * 413, 413 * 735]);
	assert.ok(Math.abs(count(40) - 784 * 441) < 2_000, `the wide one has ${count(40)} pixels`);
	assert.ok(sheet.width <= 1568 && (count(40) + count(120) + count(200)) / (sheet.width * sheet.height) > 0.8, `${sheet.width}x${sheet.height}`);
	assert.ok(count(255) > 100, "labels");
	assert.equal(packTiles(tiles.slice(0, 1), 1568).width, 1568);
});
