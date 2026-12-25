import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { changesIn, type Change } from "./place-changes.js";

const ROKIT = fileURLToPath(new URL("../../../rokit.toml", import.meta.url));
const TREE = {
	$className: "DataModel",
	ServerScriptService: { Game: { $path: "src" } },
	Workspace: {
		Door: { $className: "Part", $properties: { Color: [1, 0, 0], CustomPhysicalProperties: { PhysicalProperties: { density: 1, friction: 1, elasticity: 0, frictionWeight: 1, elasticityWeight: 1, acousticAbsorption: 1 } } } },
		Knob: { $className: "Part", $properties: { CFrame: { CFrame: { position: [0, 1, 0], orientation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] } } } },
		Sparks: { $className: "ParticleEmitter", $properties: { Size: { NumberSequence: { keypoints: [{ time: 0, value: 1, envelope: 0 }, { time: 1, value: 0, envelope: 0 }] } }, Lifetime: { NumberRange: [1, 2] } } },
		Label: { $className: "TextLabel", $properties: { Size: { UDim2: [[1, 0], [0, 20]] }, Text: "Open", Font: "Code", FontFace: { Font: { family: "rbxasset://fonts/families/Ubuntu.json", weight: "Thin", style: "Normal" } } } },
	},
};

/** Builds a project of these files, each time under another name. */
function builder(t: { after: (work: () => void) => void }) {
	const folder = mkdtempSync(join(tmpdir(), "tart-changes-"));
	t.after(() => rmSync(folder, { recursive: true, force: true }));
	copyFileSync(ROKIT, join(folder, "rokit.toml"));
	let builds = 0;
	return (files: Record<string, string>, tree: object = TREE): string => {
		rmSync(join(folder, "src"), { recursive: true, force: true });
		for (const [name, text] of Object.entries(files)) {
			mkdirSync(dirname(join(folder, "src", name)), { recursive: true });
			writeFileSync(join(folder, "src", name), text);
		}
		writeFileSync(join(folder, "default.project.json"), JSON.stringify({ name: "Changes", tree }));
		const built = `${++builds}.rbxl`;
		execFileSync("rojo", ["build", "-o", built], { cwd: folder, stdio: "pipe" });
		return join(folder, built);
	};
}

const said = (changes: Change[]) => changes.map(({ path, to, from }) => `${path.slice(1).map(([name, className]) => `${name}:${className}`).join("/")} ${JSON.stringify(from)} -> ${JSON.stringify(to)}`);

test("scripts and folders that changed between two builds are told apart from all else that did", (t) => {
	const build = builder(t);
	const files = { "Prices.luau": "return 1", "Main.server.luau": "print(1)", "Old/Gone.luau": "return 'é'", "Same.luau": "return 0" };
	const opened = build(files);
	assert.deepEqual(changesIn(opened, undefined, build(files)), { scripts: [], others: [] });

	const now = build({ "Prices.luau": "return 2", "Main.server.luau": "print(1)", "New/Till.client.luau": "print(2)", "Same.luau": "return 0" });
	const { scripts, others } = changesIn(opened, undefined, now);
	assert.deepEqual(others, []);
	assert.deepEqual(said(scripts).sort(), [
		'Game:Folder/New:Folder [] -> {}',
		'Game:Folder/New:Folder/Till:LocalScript [] -> {"source":"print(2)"}',
		'Game:Folder/Old:Folder [{}] -> undefined',
		`Game:Folder/Old:Folder/Gone:ModuleScript [{"source":"return 'é'"}] -> undefined`,
		'Game:Folder/Prices:ModuleScript [{"source":"return 1"}] -> {"source":"return 2"}',
	]);
	assert.ok(scripts.every(({ path }, index) => index === 0 || path.length >= scripts[index - 1]!.path.length), "parents first");

	const later = build({ ...files, "Prices.luau": "return 3" });
	assert.deepEqual(said(changesIn(opened, now, later).scripts).filter((line) => line.includes("Prices")), ['Game:Folder/Prices:ModuleScript [{"source":"return 1"},{"source":"return 2"}] -> {"source":"return 3"}']);
	assert.ok(said(changesIn(opened, now, later).scripts).some((line) => /Till:LocalScript .* -> undefined/.test(line)), "what only an update had brought goes again");
});

test("what Tart can't bring over is named, once for all that is in it", (t) => {
	const build = builder(t);
	const files = { "Prices.luau": "return 1" };
	const opened = build(files);
	const { Door, Sparks: _sparks, ...rest } = TREE.Workspace;
	const moved = {
		...TREE,
		Workspace: { ...rest, $properties: { Gravity: 50 }, Door: { ...Door, $properties: { ...Door.$properties, Color: [0, 1, 0] } }, Shop: { $className: "Model", Sign: { $className: "Part" }, Opener: { $className: "Folder" } } },
	};
	const { scripts, others } = changesIn(opened, undefined, build({ ...files, "Data.meta.json": "{}" , "Prices.meta.json": '{"attributes":{"Sale":true}}' }, moved));
	assert.deepEqual(scripts, []);
	assert.deepEqual(others.map((name) => name.replace(/ \(.*/, "")).sort(), ["ServerScriptService.Game.Prices", "Workspace", "Workspace.Door", "Workspace.Shop", "Workspace.Sparks"]);
	assert.ok(others.some((name) => /^Workspace\.Door \(Color3uint8\)$/.test(name)) && others.some((name) => /Gravity/.test(name)), others.join("; "));
});

test("a file that isn't a place Tart can read says so", (t) => {
	const build = builder(t);
	const place = build({ "A.luau": "" });
	writeFileSync(`${place}.bad`, "<roblox xmlns");
	assert.throws(() => changesIn(place, undefined, `${place}.bad`), /ends too early|isn't a binary place/);
});
