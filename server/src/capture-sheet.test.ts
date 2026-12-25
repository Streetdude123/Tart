import assert from "node:assert/strict";
import { test } from "node:test";
import { blankSheet, drawPicture, gridOf, packOf, type Layout } from "./capture-sheet.js";
import { Surface } from "./image.js";

function solid(value: number, width = 400, height = 200): Surface {
	const surface = new Surface(width, height);
	surface.pixels.fill(value);
	return surface;
}

function drawn(pictures: Surface[], layout: Layout): Surface {
	const sheet = blankSheet(layout);
	for (const [index, picture] of pictures.entries()) drawPicture(sheet, picture, layout.places[index]!, `v${index}`);
	return sheet;
}

test("views land in a grid that respects maxSide", () => {
	const views = [40, 120, 200].map((value) => solid(value));
	const sheet = drawn(views, gridOf(views, 600, "over"));
	assert.deepEqual([sheet.width, sheet.height], [600, 300]);
	const middle = (column: number, row: number) => sheet.pixels[((row * 150 + 100) * 600 + column * 300 + 150) * 4];
	assert.deepEqual([middle(0, 0), middle(1, 0), middle(0, 1), middle(1, 1)], [40, 120, 200, 24]);
});

test("a film of 24 keeps the shape of the view, its labels off the picture, and another client's view its own shape", () => {
	const sizes = Array.from({ length: 24 }, (_, index) => (index === 3 ? { width: 735, height: 413 } : { width: 1576, height: 560 }));
	const sheet = gridOf(sizes, 2048, "above");
	assert.ok(sheet.width <= 2048 && sheet.height < 1000, `${sheet.width}x${sheet.height}`);
	const [first, , , other] = sheet.places;
	assert.ok(first!.width >= 400 && first!.y > 0);
	assert.ok(Math.abs(other!.width / other!.height - 735 / 413) < 0.02, `${other!.width}x${other!.height}`);
	assert.deepEqual(gridOf([{ width: 200, height: 100 }], 2048, "above").places[0]!.width, 200, "never larger than it was");
});

test("a plain sheet is the picture alone, with no border or label over it", () => {
	const marked = (label: "over" | "none") => drawn([solid(200)], gridOf([solid(200)], 400, label)).pixels.some((v) => v !== 200 && v !== 255);
	assert.equal(marked("none"), false);
	assert.equal(marked("over"), true);
});

test("devices share a sheet at one scale each, whole, side by side and with their labels beside the picture", () => {
	const views = [solid(40, 1576, 560), solid(120, 735, 413), solid(200, 413, 735)];
	const sheet = drawn(views, packOf(views, 1568));
	const count = (value: number) => {
		let found = 0;
		for (let at = 0; at < sheet.pixels.length; at += 4) if (sheet.pixels[at] === value) found++;
		return found;
	};
	assert.deepEqual([count(120), count(200)], [735 * 413, 413 * 735]);
	assert.ok(Math.abs(count(40) - 784 * 441) < 2_000, `the wide one has ${count(40)} pixels`);
	assert.ok(sheet.width <= 1568 && (count(40) + count(120) + count(200)) / (sheet.width * sheet.height) > 0.8, `${sheet.width}x${sheet.height}`);
	assert.ok(count(255) > 100, "labels");
	assert.equal(packOf(views.slice(0, 1), 1568).width, 1568);
});
