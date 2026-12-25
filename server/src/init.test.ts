import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { searchCatalog } from "./codemode/schema-to-ts.js";
import { guideNames, readGuide } from "./guides.js";
import { AGENTS_BLOCK, initProject } from "./init.js";
import { DEFAULT_MAX_RETURN_CHARS } from "./spill.js";

function game(files: Record<string, string | Buffer> = {}) {
	const folder = mkdtempSync(join(tmpdir(), "tart-init-"));
	for (const [name, text] of Object.entries(files)) {
		mkdirSync(join(folder, name, ".."), { recursive: true });
		writeFileSync(join(folder, name), text);
	}
	return { folder, read: () => readFileSync(join(folder, "AGENTS.md"), "utf8"), [Symbol.dispose]: () => rmSync(folder, { recursive: true, force: true }) };
}

test("init writes AGENTS.md, and a second run changes nothing", () => {
	using made = game();
	assert.match(initProject(made.folder), /^Added/);
	assert.equal(made.read(), `${AGENTS_BLOCK}\n`);
	assert.match(initProject(made.folder), /already up to date/);
	assert.equal(made.read(), `${AGENTS_BLOCK}\n`);
});

test("init keeps the person's own text and line endings, and replaces only its own block", () => {
	using made = game({ "AGENTS.md": "# My game\r\n\r\nUse tabs.\r\n" });
	initProject(made.folder);
	const block = AGENTS_BLOCK.replaceAll("\n", "\r\n");
	assert.equal(made.read(), `# My game\r\n\r\nUse tabs.\r\n\r\n${block}\r\n`);

	writeFileSync(join(made.folder, "AGENTS.md"), `${made.read().replace("Roblox Studio, through Tart", "An older text")}\r\nMore of mine.\r\n`);
	assert.match(initProject(made.folder), /^Updated/);
	assert.equal(made.read(), `# My game\r\n\r\nUse tabs.\r\n\r\n${block}\r\n\r\nMore of mine.\r\n`);
});

test("init leaves a file alone when it can't tell what is Tart's, or can't read it", () => {
	const broken = [AGENTS_BLOCK.replace("<!-- tart:end -->", ""), `${AGENTS_BLOCK}\n${AGENTS_BLOCK}`, "notes\n<!-- tart:end -->\n", Buffer.from("\ufeffnotes", "utf16le")];
	for (const text of broken) {
		using made = game({ "AGENTS.md": text });
		assert.throws(() => initProject(made.folder), /run init again/);
		assert.deepEqual(readFileSync(join(made.folder, "AGENTS.md")), Buffer.from(text));
	}
	assert.throws(() => initProject(join(tmpdir(), "tart-no-such-folder")), /There is no folder/);
	assert.throws(() => initProject(join(import.meta.dirname, "..", "..")), /Tart's own folder/);
});

test("init says when a CLAUDE.md keeps Claude Code from reading AGENTS.md", () => {
	const hidden = /Add the line "@AGENTS\.md"/;
	using own = game({ "CLAUDE.md": "# Rules" });
	assert.match(initProject(own.folder), hidden);
	using above = game({ "CLAUDE.md": "# Rules", "game/default.project.json": "{}" });
	assert.match(initProject(join(above.folder, "game")), hidden);
	using imported = game({ "CLAUDE.md": "@AGENTS.md\n# Rules" });
	assert.doesNotMatch(initProject(imported.folder), hidden);
	using none = game();
	assert.doesNotMatch(initProject(none.folder), hidden);
});

test("the block names every guide, stays short, and help gives each one whole", () => {
	const named = [...AGENTS_BLOCK.matchAll(/^- `([\w-]+)`:/gm)].map((match) => match[1]);
	assert.deepEqual(named.sort(), guideNames().sort());
	assert.ok(AGENTS_BLOCK.length <= 1_600, `the block is ${AGENTS_BLOCK.length} characters`);
	for (const name of guideNames()) {
		const text = searchCatalog([], name);
		assert.match(text, /^Its links are files in .*\n\n# /);
		assert.ok(text.length < DEFAULT_MAX_RETURN_CHARS, `${name} is ${text.length} characters`);
	}
});

test("every file a guide links to can be read with help, and nothing outside the guides can", () => {
	let links = 0;
	for (const name of guideNames()) {
		for (const [, a, b] of readGuide(name)!.matchAll(/\]\(((?:\.\.\/|references\/)[^)]+)\)|`((?:\.\.\/|references\/)[\w./-]+)`/g)) {
			links++;
			assert.ok(readGuide(`${name}/${a ?? b}`), `${name} links to ${a ?? b}`);
		}
	}
	assert.ok(links > 20, `only ${links} links found`);
	for (const outside of ["tart-ui/../../../package.json", "../package.json", "tart-ui/../../settings.json", "tart-none", ""]) assert.equal(readGuide(outside), undefined, outside);
});
