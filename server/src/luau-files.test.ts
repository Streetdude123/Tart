import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { LuauFiles, namesFile } from "./luau-files.js";

const root = mkdtempSync(join(tmpdir(), "tart-files-"));
const folder = join(root, "project");
mkdirSync(join(folder, "src", "my dir"), { recursive: true });
mkdirSync(join(root, "project-secrets"));
const write = (path: string, text: string) => writeFileSync(join(root, path), text);
write("project/src/Kit.luau", "\uFEFFlocal a = 1\r\nreturn a\r\n");
write("project/src/my dir/Old.lua", "return 2");
write("project/notes.txt", "secret");
write("project/empty.luau", "\n");
write("project/big.luau", "x".repeat(4 * 1024 * 1024 + 1));
write("project-secrets/Key.luau", "return 'key'");
after(() => rmSync(root, { recursive: true, force: true }));

const KIT = "local a = 1\nreturn a\n";

describe("Luau from a file", () => {
	it("tells a file from Luau that starts with an attribute", () => {
		for (const luau of ["@native function f() end return f()", "@native\nlocal function f() end", "@checked @native function f() end", "@[native] function f() end return x.lua", "@native local function f() end return x.lua", "return 1", "-- @a.luau"]) {
			assert.equal(namesFile(luau), false, luau);
		}
		for (const file of ["@a.luau", "@src/my dir/Old.lua", " @C:\\x\\y.luau\n", "@notes.txt", "@src/no way.txt"]) assert.equal(namesFile(file), true, file);
	});

	it("reads files in the folder, in every shape luau comes in", () => {
		const files = new LuauFiles(folder);
		assert.equal(files.load("@src/Kit.luau"), KIT);
		assert.equal(files.load(`@${join(folder, "src", "Kit.luau")}`), KIT);
		assert.deepEqual(files.load({ kit: "@./src/Kit.luau", old: "@src/my dir/Old.lua", own: "@native function f() end" }), { kit: KIT, old: "return 2", own: "@native function f() end" });
	});

	it("refuses everything else, and says what's allowed", (t) => {
		const files = new LuauFiles(folder);
		const refused = (path: string, why: RegExp) =>
			assert.throws(() => files.load(`@${path}`), (err: Error) => why.test(err.message) && err.message.includes(`takes a .luau or .lua file of up to 4 MB inside ${folder}`), path);
		refused("../project-secrets/Key.luau", /outside/);
		refused("src/../../project-secrets/Key.luau", /outside/);
		refused(join(root, "project-secrets", "Key.luau"), /outside/);
		refused("//server/share/Key.luau", /outside/);
		refused("notes.txt", /isn't a Luau file/);
		refused("src/Gone.luau", /no such file/);
		refused("big.luau", /4\.0 MB/);
		refused("empty.luau", /empty/);
		try {
			symlinkSync(join(root, "project-secrets"), join(folder, "linked"), "junction");
		} catch {
			return t.diagnostic("this machine makes no links");
		}
		refused("linked/Key.luau", /links to something else/);
	});

	it("reads what the project says about being ready, and why a file can't be used", () => {
		const tart = join(folder, ".tart");
		assert.deepEqual(new LuauFiles(folder).readyChecks(), {});
		mkdirSync(tart);
		writeFileSync(join(tart, "ready.server.luau"), "return true");
		assert.deepEqual(new LuauFiles(folder).readyChecks(), { server: "--[[@.tart/ready.server.luau]]return true" });
		writeFileSync(join(tart, "ready.client.luau"), " ");
		assert.match(new LuauFiles(folder).readyChecks().problem!, /Can't read "\.tart\/ready\.client\.luau": it is empty/);
		rmSync(tart, { recursive: true });
	});

	it("marks code for Tart to compile, but never a script of the game's", () => {
		const files = new LuauFiles(folder);
		const marked = `--[[@src/Kit.luau]]${KIT}`;
		const file = "@src/Kit.luau";
		assert.deepEqual(files.fill("run_luau", { code: file, context: "server" }), { code: marked, context: "server" });
		assert.deepEqual(files.fill("run_luau", { code: KIT }), { code: marked });
		assert.deepEqual(files.fill("run_timeline", { events: [{ at: 0, code: file }], assertion: "return true" }), { events: [{ at: 0, code: marked }], assertion: "return true" });
		assert.deepEqual(files.fill("define", { libs: { Kit: file } }), { libs: { Kit: marked } });
		assert.deepEqual(files.fill("define", { name: "Kit", source: file }), { name: "Kit", source: marked });
		assert.deepEqual(files.fill("apply_fix", { source: file }), { source: KIT });
		assert.deepEqual(files.fill("try_scripts", { scripts: [{ script: "A", source: file }] }), { scripts: [{ script: "A", source: KIT }] });
		files.edited(KIT, "return 3");
		assert.deepEqual(files.fill("run_luau", { code: "return 3" }), { code: "--[[@src/Kit.luau (edited)]]return 3" });
	});
});
