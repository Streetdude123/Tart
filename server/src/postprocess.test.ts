import assert from "node:assert/strict";
import { randomFillSync } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.TART_HOME = mkdtempSync(join(tmpdir(), "tart-postprocess-"));
const { inlinePicture, settle } = await import("./postprocess.js");

const { localService } = await import("./mcp.js");
const { fakeSocket, openRegistry, openSession } = await import("./bridge/stand-ins.testing.js");
const { renderUiScene } = await import("./ui.js");
const { encodePng, pngSize, rasterize, Surface } = await import("./image.js");
const { encodeJpeg } = await import("./jpeg.js");
const { receiveFrame } = await import("./capture-pixels.js");

const upload = { name: "coin", file: "no-such-image-here", userId: 1 };

test("an upload that didn't happen is an error, so code that awaits it stops", async () => {
	const reply = await settle("upload_image", { content: [], job: upload });
	assert.equal(reply.isError, true);
	assert.match(JSON.stringify(reply.content), /render it first/);
});

test("a picture the API would refuse is shown smaller, in the same format", () => {
	const noise = new Surface(1400, 1000);
	randomFillSync(noise.pixels);
	const png = inlinePicture(encodePng(noise), { text: "" });
	const { width, height } = pngSize(png.bytes!)!;
	assert.ok(png.bytes!.length * (4 / 3) < 5_000_000 && width > 900 && Math.abs(width / height - 1.4) < 0.01, `${png.bytes!.length} bytes, ${width}x${height}`);

	const photo = new Surface(2900, 2000);
	randomFillSync(photo.pixels);
	const jpeg = inlinePicture(encodeJpeg(photo), { text: "", mimeType: "image/jpeg", surface: photo });
	assert.ok(jpeg.bytes!.length * (4 / 3) < 5_000_000 && jpeg.bytes!.readUInt16BE(0) === 0xffd8, jpeg.note);

	const fine = encodePng(new Surface(3000, 2));
	assert.deepEqual(inlinePicture(fine, { text: "" }), { bytes: fine });
});

test("a sheet wider than the API takes comes back smaller, and says so", async () => {
	const [width, height] = [4000, 100];
	receiveFrame({ batchId: "wide", angle: "front", width, height, pixels: Buffer.alloc(width * height * 4, 90).toString("base64") });
	const { content } = await settle("capture_view", { content: [], job: { batchId: "wide", angles: ["front"], maxSide: 8000, name: "wide" } });
	assert.match(JSON.stringify(content[0]), /4000x100.*shown here at 3000x75/);
	assert.equal(content[1]!.type, "image");
});

test("a shrunk picture keeps its clear parts clear and its colors clean", () => {
	const drawn = new Surface(4, 2);
	drawn.pixels.set([200, 100, 50, 255]);
	const small = drawn.shrunk(2, 1);
	assert.deepEqual([...small.pixels], [200, 100, 50, 64, 0, 0, 0, 0]);
});

test("the bridge is busy until the upload is over, or a restart then would publish it twice", async (t) => {
	const images = join(process.env.TART_HOME!, "images");
	mkdirSync(images, { recursive: true });
	writeFileSync(join(images, "coin.png"), encodePng(new Surface(1, 1)));
	process.env.ROBLOX_API_KEY = "test";
	const answer = { content: [], job: { ...upload, file: "coin", allowSmall: true } };
	const send = (raw: string) => queueMicrotask(() => studio.handleReply({ jsonrpc: "2.0", id: JSON.parse(raw).id, result: answer, job: answer.job } as never));
	const studio = openSession("s", fakeSocket(send), [{ name: "upload_image", description: "", inputSchema: {} }]);
	const registry = openRegistry(studio);
	const busy: boolean[] = [];
	t.mock.method(globalThis, "fetch", async () => {
		busy.push(registry.isBusy());
		return new Response("no", { status: 500 });
	});
	await localService(registry).call("upload_image", { file: "coin" });
	assert.deepEqual([busy, registry.isBusy()], [[true], false]);
});

test("a screenshot draws the picture this server uploaded as an asset", async (t) => {
	const images = join(process.env.TART_HOME!, "images");
	mkdirSync(images, { recursive: true });
	const red = new Surface(1, 1);
	red.pixels.set([255, 0, 0, 255]);
	writeFileSync(join(images, "gem.png"), encodePng(red));
	process.env.ROBLOX_API_KEY = "test";
	t.mock.method(globalThis, "fetch", async () => Response.json({ done: true, response: { assetId: "777" } }));
	const { content } = await settle("upload_image", { content: [], job: { ...upload, file: "gem", allowSmall: true } });
	assert.match(JSON.stringify(content), /rbxassetid:\/\/777/);

	const image = { color: [1, 1, 1], a: 1, asset: 777 };
	const { surface } = renderUiScene({ width: 4, height: 4, nodes: [{ k: "image", x: 0, y: 0, w: 4, h: 4, image }] } as never);
	assert.deepEqual([...surface.pixels.subarray(0, 4)], [255, 0, 0, 255]);
});

test("where a file went reaches a caller who only reads the data", async () => {
	const reply = await settle("export_rbxm", { content: [], structuredContent: { roots: 1 }, job: { name: "map", ext: "rbxm", data: "AAAA" } });
	assert.match(String(reply.structuredContent?.note), /map\.rbxm/);
	assert.equal(reply.structuredContent?.roots, 1);
});

test("what lies far outside the picture costs nothing to draw", { timeout: 5_000 }, () => {
	const far = 1e6;
	const all = { x: -far, y: -far, w: 2 * far, h: 2 * far };
	const { surface } = renderUiScene({ width: 8, height: 8, nodes: [
		{ k: "rect", ...all, bg: [1, 0, 0], a: 1, stroke: { color: [0, 0, 0], a: 1, t: 1 } },
		{ k: "image", ...all, a: 0, image: { color: [1, 1, 1], a: 0.5 } },
	] });
	assert.equal(surface.pixels[0], 255);
	const drawn = rasterize({ width: 8, height: 8, ops: [
		{ kind: "rect", ...all, color: [0, 1, 0] },
		{ kind: "line", x1: -far, y1: -far, x2: far, y2: far, color: [0, 1, 0] },
		{ kind: "circle", x: 0, y: 0, r: far, color: [0, 1, 0] },
	] });
	assert.equal(drawn.pixels[1], 255);
});

test("a model rur-native can't draw is an error, and the plugin is then asked to describe the elements", async () => {
	const { drawsModels } = await import("./rur.js");
	// Not a renderer: node refuses its arguments.
	process.env.RUR_NATIVE_BIN = process.execPath;
	assert.equal(drawsModels(), true);
	const reply = await settle("screenshot_ui", { content: [], job: { rbxm: "AAAA", width: 10, height: 10 } });
	assert.equal(reply.isError, true);
	assert.match(JSON.stringify(reply.content), /run this again and Tart draws it itself/);
	assert.equal(drawsModels(), false);
	const drawn = await settle("screenshot_ui", { content: [], job: { name: "own", nodes: [], width: 10, height: 10 } });
	assert.equal(drawn.isError, undefined);
});
