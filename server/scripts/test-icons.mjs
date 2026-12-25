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

test("an icon keeps its rects, gradients, and the opacity of each shape and group, on nothing", { skip }, async (t) => {
	const box = await sandbox();
	t.after(() => box.remove());
	const spec = join(box.home, "spec.json");
	const draw = (icons) => {
		for (const [name, body] of Object.entries(icons)) writeFileSync(join(box.home, `${name}.svg`), drawing(body));
		writeFileSync(spec, JSON.stringify({ set: "t", icons: Object.fromEntries(Object.keys(icons).map((name) => [name, `./${name}.svg`])) }));
		execFileSync(process.execPath, [join(SCRIPTS, "icons.mjs"), spec], { env: box.env, stdio: "pipe" });
		return Object.keys(icons).map((name) => {
			const png = decodePng(readFileSync(join(box.home, "images", `t-${name}.png`)));
			return (x, y) => [...png.pixels.slice((Math.floor(y * png.height) * png.width + Math.floor(x * png.width)) * 4).slice(0, 4)];
		});
	};
	const isNear = (given, wanted) => assert.ok(given.every((value, at) => Math.abs(value - wanted[at]) <= 5), `${given} isn't ${wanted}`);

	const [shapes, group, gradient] = draw({
		shapes: '<rect width="50" height="100" fill="#ff0000"/><path d="M50 0H100V50H50Z" fill="#00ff00" fill-opacity="0.5"/><rect x="50" y="50" width="50" height="50" fill="#0000ff" opacity="0.25"/>',
		group: '<g opacity="0.5"><path d="M0 0H70V60H0Z" fill="#f00"/><path d="M30 0H100V60H30Z" style="fill:#00f;opacity:0.5"/></g>',
		gradient: '<defs><linearGradient id="g"><stop offset="0" stop-color="#f00"/><stop offset="1" stop-color="#00f"/></linearGradient></defs><rect width="100" height="100" fill="url(#g)"/>',
	});
	isNear(shapes(0.25, 0.5), [255, 0, 0, 255]);
	isNear(shapes(0.75, 0.25), [0, 255, 0, 128]);
	isNear(shapes(0.75, 0.75), [0, 0, 255, 64]);
	isNear(group(0.15, 0.3), [255, 0, 0, 128]);
	isNear(group(0.85, 0.3), [0, 0, 255, 64]);
	isNear(group(0.5, 0.3), [128, 0, 128, 128]);
	assert.equal(group(0.5, 0.9)[3], 0, "nothing is behind an icon");
	const [left, right] = [gradient(0.1, 0.5), gradient(0.9, 0.5)];
	assert.ok(left[0] > 200 && right[2] > 200, `the gradient runs from ${left} to ${right}`);

	assert.throws(() => draw({ empty: "<defs/>" }), /empty: nothing to draw/);
});
