import assert from "node:assert/strict";
import { test } from "node:test";
import * as zlib from "node:zlib";
import { type Frame, receiveFrame, stitchTiles, takeFrames, TILE_FORMATS } from "./capture-pixels.js";

const failed = /^\[capture_frame failed/;

function strip(batchId: string, height: number, row: number, rows: number, value: number) {
	return { batchId, angle: "iso", width: 3, height, row, pixels: Buffer.alloc(3 * rows * 4, value).toString("base64") };
}

function solid(value: number, width = 400, height = 200): Frame {
	return { width, height, pixels: Buffer.alloc(width * height * 4, value) };
}

test("row strips from an older plugin join into one frame, top to bottom", () => {
	assert.equal(receiveFrame(strip("rows", 5, 0, 2, 10)), "more");
	assert.equal(receiveFrame(strip("rows", 5, 2, 2, 20)), "more");
	assert.equal(receiveFrame(strip("rows", 5, 4, 1, 30)), "ok:");
	const pixels = takeFrames("rows").get("iso")?.pixels;
	assert.deepEqual([0, 1, 2, 3, 4].map((y) => pixels?.[y * 3 * 4]), [10, 10, 20, 20, 30]);
	assert.equal(takeFrames("rows").size, 0);
});

test("a bad strip is refused and drops the frame", () => {
	const send = (row: number, rows: number) => receiveFrame(strip("bad", 5, row, rows, 0));
	assert.match(send(2, 1), failed); // never started
	assert.match(send(0, 6), failed); // too many rows
	assert.match(receiveFrame({ ...strip("bad", 5, 0, 1, 0), width: 99999 }), failed);
	assert.equal(send(0, 1), "more");
	assert.match(send(1, 0), failed); // no rows
	assert.equal(send(0, 1), "more");
	assert.match(send(3, 1), failed); // skipped rows
	assert.match(send(1, 1), failed); // already dropped
});

test("a tile arrives whole, compressed when Node can read it", () => {
	const pixels = Buffer.from(Array.from({ length: 20 * 10 * 4 }, (_, i) => i % 251));
	const compress = (zlib as unknown as { zstdCompressSync?: (data: Buffer) => Buffer }).zstdCompressSync;
	assert.equal(TILE_FORMATS, compress ? "tiles zstd" : "tiles");

	const send = (angle: string, wire: Buffer, zstd: boolean) =>
		receiveFrame({ batchId: "tiles", angle, width: 20, height: 10, zstd, pixels: wire.toString("base64") });
	assert.equal(send("raw", pixels, false), "ok:");
	assert.match(send("short", pixels.subarray(4), false), failed);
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
