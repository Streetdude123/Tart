import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.TART_HOME = mkdtempSync(join(tmpdir(), "tart-rojo-home-"));
const { RojoMap, rojoMap } = await import("./rojo.js");

function project() {
	const dir = mkdtempSync(join(tmpdir(), "tart-rojo-"));
	for (const folder of ["src/Card", "vendor"]) mkdirSync(join(dir, folder), { recursive: true });
	writeFileSync(join(dir, "src/Card/Card.story.luau"), "return 1");
	writeFileSync(join(dir, "src/Shop.luau"), "return 1");
	writeFileSync(join(dir, "vendor/Lib.luau"), "return 1");
	writeFileSync(join(dir, "outside.luau"), "return 1");
	const tree = { ReplicatedStorage: { $path: "src", Packages: { $path: "vendor" } } };
	writeFileSync(join(dir, "default.project.json"), JSON.stringify({ tree }));
	return { dir, map: new RojoMap(join(dir, "default.project.json")) };
}

test("a script whose name holds a dot has its file, and so does one in a mount inside a mount", () => {
	const { dir, map } = project();
	assert.equal(map.fileFor(["ReplicatedStorage", "Card", "Card.story"], "ModuleScript"), join(dir, "src/Card/Card.story.luau"));
	assert.equal(map.fileFor(["ReplicatedStorage", "Packages", "Lib"], "ModuleScript"), join(dir, "vendor/Lib.luau"));
});

test("a script Studio has as it is on disk is no drift, whatever it says and wherever it runs", () => {
	const { dir, map } = project();
	const source = "return 'é 🌯'";
	writeFileSync(join(dir, "src/Shop.luau"), source);
	writeFileSync(join(dir, "src/Main.client.luau"), source);
	// What Fnv.luau gives for the same bytes.
	const hash = 3488373247;
	const scripts = [["Shop", "ModuleScript"], ["Main", "Script"]].map(([name, className]) => ({ path: ["ReplicatedStorage", name!], className: className!, hash }));
	assert.deepEqual(map.compare(scripts).filter(({ path }) => /Shop|Main/.test(path)), []);
});

test("a project that syncs no folder, or two at once, is named as the reason there are no files", () => {
	const { dir, map } = project();
	const empty = join(dir, "empty.project.json");
	writeFileSync(empty, JSON.stringify({ tree: {} }));
	assert.ok(rojoMap(new Set([map.projectPath])) instanceof RojoMap);
	assert.equal(rojoMap(new Set([empty])), `${empty} syncs no folder`);
	assert.match(String(rojoMap(new Set([empty, map.projectPath]))), /from another project/);
});

test("no name leads to a file outside the project", () => {
	const { map } = project();
	for (const names of [["..", "outside"], ["../outside"], ["..\\outside"]]) {
		assert.equal(map.fileFor(["ReplicatedStorage", ...names], "ModuleScript"), undefined);
	}
});

test("a look at one folder doesn't miss the files that belong elsewhere", () => {
	const { map } = project();
	assert.deepEqual(map.compare([], ["ReplicatedStorage", "Card"]).map(({ path, problem }) => `${problem}: ${path}`), ["not in studio: ReplicatedStorage.Card.Card.story"]);
	assert.equal(map.compare([]).length, 3);
});
