import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.TART_HOME = mkdtempSync(join(tmpdir(), "tart-postprocess-"));
const { settle } = await import("./postprocess.js");

const { localService } = await import("./mcp.js");
const { SessionRegistry } = await import("./bridge/registry.js");
const { Session } = await import("./bridge/session.js");
const { renderUiScene } = await import("./ui.js");
const { encodePng, rasterize, Surface } = await import("./image.js");

const upload = { name: "coin", file: "no-such-image-here", userId: 1 };

test("an upload that didn't happen is an error, so code that awaits it stops", async () => {
	const reply = await settle("upload_image", { content: [], job: upload });
	assert.equal(reply.isError, true);
	assert.match(JSON.stringify(reply.content), /render it first/);
});

test("the bridge is busy until the upload is over, or a restart then would publish it twice", async (t) => {
	const images = join(process.env.TART_HOME!, "images");
	mkdirSync(images, { recursive: true });
	writeFileSync(join(images, "coin.png"), encodePng(new Surface(1, 1)));
	process.env.ROBLOX_API_KEY = "test";
	const answer = { content: [], job: { ...upload, file: "coin", allowSmall: true } };
	const registry = new SessionRegistry({ record: () => {}, all: () => new Map() } as never);
	const send = (raw: string) => queueMicrotask(() => studio.handleReply({ jsonrpc: "2.0", id: JSON.parse(raw).id, result: answer, job: answer.job } as never));
	const studio = new Session({ OPEN: 1, readyState: 1, send } as never, "s", "1", "Place", [{ name: "upload_image", description: "", inputSchema: {} }]);
	registry.add(studio);
	const busy: boolean[] = [];
	t.mock.method(globalThis, "fetch", async () => {
		busy.push(registry.isBusy());
		return new Response("no", { status: 500 });
	});
	await localService(registry).call("upload_image", { file: "coin" });
	assert.deepEqual([busy, registry.isBusy()], [[true], false]);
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
