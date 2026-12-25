import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { decodePng } from "../dist/image.js";
import { sandbox } from "./harness.mjs";

const SCRIPTS = dirname(fileURLToPath(import.meta.url));
const skip = !existsSync(join(SCRIPTS, "..", "..", "openpencil-headless", "node_modules")) && "OpenPencil isn't installed";
const drawing = (body) => `<svg width="24" height="24" viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">${body}</svg>`;

test("an icon keeps its rects, and each shape its own opacity", { skip }, async (t) => {
	const box = await sandbox();
	t.after(() => box.remove());
	const spec = join(box.home, "spec.json");
	const run = (body) => {
		writeFileSync(join(box.home, "one.svg"), drawing(body));
		writeFileSync(spec, JSON.stringify({ set: "t", icons: { one: "./one.svg" } }));
		execFileSync(process.execPath, [join(SCRIPTS, "icons.mjs"), spec], { env: box.env, stdio: "pipe" });
	};

	run('<rect width="50" height="100" fill="#ff0000"/><path d="M50 0H100V50H50Z" fill="#00ff00" fill-opacity="0.5"/><rect x="50" y="50" width="50" height="50" fill="#0000ff" opacity="0.5" fill-opacity="0.5"/>');
	const png = decodePng(readFileSync(join(box.home, "images", "t-one.png")));
	const at = (x, y) => [...png.pixels.slice((Math.floor(y * png.height) * png.width + Math.floor(x * png.width)) * 4).slice(0, 4)];
	assert.deepEqual(at(0.25, 0.5), [255, 0, 0, 255]);
	const [, green, , half] = at(0.75, 0.25);
	assert.ok(green > 250 && Math.abs(half - 128) <= 2, `the green is ${at(0.75, 0.25)}`);
	const [, , blue, quarter] = at(0.75, 0.75);
	assert.ok(blue > 250 && Math.abs(quarter - 64) <= 2, `the blue is ${at(0.75, 0.75)}`);

	assert.throws(() => run('<g opacity="0.5"><path d="M0 0H9V9Z"/></g>'), /one: put opacity on the shapes themselves/);
	assert.throws(() => run("<text>hi</text>"), /one: nothing to draw/);
});
