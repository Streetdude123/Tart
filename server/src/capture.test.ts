import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const home = mkdtempSync(join(tmpdir(), "tart-capture-"));
process.env.TART_HOME = home;
process.env.LOCALAPPDATA = home;
after(() => rmSync(home, { recursive: true, force: true }));
const { receivePictures, receiveReady, stitchContactSheet } = await import("./capture.js");
const { settle } = await import("./postprocess.js");
const { encodePng, Surface } = await import("./image.js");
const { encodeJpeg } = await import("./jpeg.js");

const folder = join(home, "Roblox", "tmp-capture-storage");
mkdirSync(folder, { recursive: true });
let count = 0;

/** Has a Studio process write a picture at a moment, and gives what the plugin knows of it. */
function studioWrites(process: number, at: number, width = 64, height = 36) {
	const surface = new Surface(width, height);
	surface.pixels.fill(90);
	const path = join(folder, `wob-${process}${String(count++).padStart(6, "0")}`);
	writeFileSync(path, encodePng(surface));
	utimesSync(path, at / 1000, at / 1000);
	return { asked: at - 300, ready: at + 1 };
}
const sizeOf = async (batchId: string) => /\((\d+x\d+)/.exec((await stitchContactSheet({ batchId }))?.text ?? "")?.[1];

test("pictures become one JPEG, on disk and in the reply, naming any that left no file", async () => {
	const front = { name: "front", ...studioWrites(811, 500_000) };
	assert.equal(receivePictures({ batchId: "b1", frames: [front, { name: "back", asked: 1, ready: 2 }] }), "ok:811");
	const { text, png, mimeType, surface } = (await stitchContactSheet({ batchId: "b1", name: "shot" }))!;
	assert.equal(mimeType, "image/jpeg");
	assert.match(text, /64x36.*missing: back/);
	assert.deepEqual(readFileSync(join(home, "views", "shot.jpg")), png);
	assert.deepEqual(png, encodeJpeg(surface!));
	assert.equal(await stitchContactSheet({ batchId: "b1" }), undefined, "it is made once");
});

test("a picture is found by when it was ready, and never mistaken for another process's", async () => {
	studioWrites(812, 1_000_000, 11, 9);
	const own = studioWrites(812, 1_000_300, 12, 9);
	const ask = (more: object, frames = [own]) => receivePictures({ batchId: "b2", frames, ...more });
	assert.equal(ask({}), "ok:812");
	assert.equal(await sizeOf("b2"), "12x9");

	studioWrites(9044, 1_000_150, 13, 9);
	assert.equal(ask({}), "ok:812", "one written long before it was ready isn't it");
	await sizeOf("b2");
	studioWrites(9044, 1_000_295, 13, 9);
	assert.equal(ask({}), "again");
	assert.equal(ask({ process: "812" }), "ok:812");
	assert.equal(await sizeOf("b2"), "12x9");
	assert.match(ask({}, [{ asked: 1_000_400, ready: 1_000_700 }]), /left no file/);
	assert.equal(receivePictures({ frames: [own], process: "812" }), "ok:812", "only to learn the process");
});

test("a picture outlives the folder, which any Studio that starts empties", async () => {
	const early = studioWrites(40, 1_500_000, 15, 9);
	receiveReady(early);
	for (const name of readdirSync(folder)) rmSync(join(folder, name));
	const frames = [{ name: "early", ...early }, { name: "late", ...studioWrites(40, 1_500_400, 15, 9) }];
	assert.equal(receivePictures({ batchId: "b4", frames }), "ok:40");
	assert.doesNotMatch((await stitchContactSheet({ batchId: "b4" }))!.text, /missing/);
});

test("two processes that film at once are told apart by what fits all their pictures", () => {
	const frames = [0, 200, 400].map((later) => studioWrites(21, 2_000_000 + later));
	for (const later of [5, 170, 395]) studioWrites(22, 2_000_000 + later);
	assert.equal(receivePictures({ batchId: "b3", frames }), "ok:21");
});

test("every client's pictures of a timeline are on its one sheet, in order of time, and a call with none has none", async () => {
	const taken = (player: number, at: number, name?: string) => receivePictures({ batchId: "t1", player, notes: [`note ${player}`], frames: [{ name, at, ...studioWrites(30 + player, 3_000_000 + player * 50_000) }] });
	taken(2, 0.5, "hit");
	const alone = (await stitchContactSheet({ batchId: "t1" }))!;
	taken(2, 0.5, "hit");
	taken(1, 0.25);
	const { content } = await settle("run_timeline", { content: [{ type: "text", text: "PASS" }], job: { batchId: "t1" } });
	assert.deepEqual(content.map(({ type }) => type), ["text", "text", "image"]);
	assert.match(JSON.stringify(content[1]), /note 2; note 1/);
	assert.ok(alone.surface!.height > 36, "the label is above the picture, not over its HUD");
	assert.deepEqual(await settle("run_timeline", { content: [], job: { batchId: "none" } }), { content: [] });
	receivePictures({ batchId: "t2", notes: ["the display is off"], frames: [] });
	assert.equal((await stitchContactSheet({ batchId: "t2" }))!.text, "[no pictures: the display is off]");
});
