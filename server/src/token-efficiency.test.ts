import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import type { ToolService } from "./mcp.js";
import { codeModeService } from "./codemode/service.js";
import { pluginTools } from "./codemode/plugin-tools.js";
import { renderReturn } from "./codemode/render.js";
import { searchCatalog } from "./codemode/schema-to-ts.js";
import { LibStore } from "./libs.js";
import { queryTool } from "./query.js";
import { SpillStore } from "./spill.js";

function tempDir(prefix: string): string {
	return mkdtempSync(join(tmpdir(), prefix));
}

describe("SpillStore", () => {
	it("clips oversized text, reads slices, greps lines, and evicts past maxEntries", () => {
		const store = new SpillStore(20);
		const big = Array.from({ length: 1000 }, (_, i) => `line-${i + 1}: ${"x".repeat(45)}`).join("\n");
		const capped = store.cap(big, 8_000);
		assert.equal(capped.truncated, true);
		assert.ok(capped.text.includes(`gizmo.out("${capped.spillId}",{offset:8000})`));
		assert.ok(store.read(capped.spillId!, { offset: 8_000, limit: 200 }).text.startsWith(big.slice(8_000, 8_100)));
		assert.match(store.read(capped.spillId!, { grep: "line-999" }).text, /^999: line-999:/);

		for (let i = 0; i < 20; i++) store.write(`payload-${i}`);
		assert.equal(store.read("r1").ok, false);
		assert.equal(store.read("r21").text, "payload-19");
	});

	it("greps one long line by showing what is around each match, with an offset that reads it back", () => {
		const store = new SpillStore();
		const json = JSON.stringify(Array.from({ length: 500 }, (_, i) => `Workspace.Part${i}`));
		const id = store.write(json);
		const found = store.read(id, { grep: "Part321\"" }).text;
		assert.ok(found.length < 300, found);
		const offset = Number(/^@(\d+): /.exec(found)![1]);
		assert.ok(store.read(id, { offset, limit: 200 }).text.includes("Part321"));
	});
});

describe("renderReturn", () => {
	it("drops the envelope of a returned call", () => {
		assert.equal(renderReturn({ text: "a\n\"b\"" }), "a\n\"b\"");
		assert.equal(renderReturn({ data: { ok: true, value: 7, logs: [] } }), "7");
		assert.equal(renderReturn({ data: { ok: true, logs: [] } }), "ok, returned nil");
		assert.equal(renderReturn({ ok: true, value: "done", logs: ["  [print] hi"] }), "done\n[output]\n  [print] hi");
		assert.equal(renderReturn({ ok: true, count: 3 }), '{"ok":true,"count":3}');
	});

	it("prints lists of similar objects as a table that still holds every value", () => {
		const rows = Array.from({ length: 6 }, (_, i) => ({ path: `Workspace.Store.Shelf.Can${i}`, size: i, ...(i === 2 ? { extra: true } : {}) }));
		const text = renderReturn({ total: 6, rows });
		assert.ok(text.length < JSON.stringify({ total: 6, rows }).length * 0.7, text);
		const { rows: table } = JSON.parse(text);
		assert.deepEqual(table.cols, ["path", "size", "extra"]);
		assert.equal(table.prefix.path + table.rows[2][0], rows[2]!.path);
		assert.deepEqual(table.rows.map((row: unknown[]) => row[2]), [null, null, true, null, null, null]);
		assert.equal(renderReturn([{ a: 1 }, { a: 2 }]), '[{"a":1},{"a":2}]');
	});

	it("prints a 32-bit float as it was written", () => {
		assert.equal(renderReturn([Math.fround(0.3), Math.fround(12.345), 0.1 + 0.2, 1734567890.12345, 5]), "[0.3,12.345,0.3,1734567890.123,5]");
	});
});

describe("LibStore", () => {
	it("persists per place, diffs per session, recompiles on hash change, and evicts by count", () => {
		const dir = tempDir("gizmo-libs-");
		try {
			const store = new LibStore(dir, 3, 1024);
			const saved = store.set("place1", "Kit", "return { A = 1 }", ["A"]);
			assert.equal(saved.name, "Kit");
			assert.deepEqual(saved.exports, ["A"]);

			// Reload from disk in a fresh LibStore instance
			const reloaded = new LibStore(dir, 3, 1024);
			const list = reloaded.list("place1");
			assert.equal(list.length, 1);
			assert.equal(list[0]!.hash, saved.hash);
			assert.deepEqual(list[0]!.exports, ["A"]);

			// Session shipping delta
			const shipped = new Map<string, string>();
			const d1 = reloaded.diffForSession("place1", shipped);
			assert.ok(d1.toShip?.Kit);
			reloaded.markShipped(shipped, d1);

			// Unchanged -> nothing to ship
			const d2 = reloaded.diffForSession("place1", shipped);
			assert.equal(d2.toShip, undefined);
			assert.equal(d2.toDelete, undefined);

			// Update source -> new hash shipped
			reloaded.set("place1", "Kit", "return { A = 2, B = 3 }", ["A", "B"]);
			const d3 = reloaded.diffForSession("place1", shipped);
			assert.ok(d3.toShip?.Kit);
			reloaded.markShipped(shipped, d3);

			// LRU eviction past 3 libs
			reloaded.set("place1", "Two", "return {}", []);
			reloaded.set("place1", "Three", "return {}", []);
			reloaded.set("place1", "Four", "return {}", []);
			assert.equal(reloaded.list("place1").length, 3);
			assert.equal(reloaded.list("place1").some((l) => l.name === "Kit"), false);

			// Invalid name rejected
			assert.throws(() => reloaded.set("place1", "bad_name", "return {}", []));
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("codeModeService token efficiency", () => {
	function makeFakeInner(onCall: (name: string, args: Record<string, unknown>) => CallToolResult): ToolService {
		const tools: Tool[] = [
			{
				name: "run_luau",
				description: "Runs Luau in Studio. " + "Detailed docs ".repeat(100),
				inputSchema: {
					type: "object",
					properties: {
						code: { type: "string", description: "Luau body." },
						format: { type: "string", enum: ["text", "json"], description: "Output format." },
					},
					required: ["code"],
				},
			},
			{
				name: "screenshot_ui",
				description: "Captures a UI PNG.",
				inputSchema: { type: "object", properties: {} },
			},
		];
		return {
			list: () => tools,
			call: async (name, args) => onCall(name, args),
			onChanged: () => {},
			offChanged: () => {},
		};
	}

	it("supports `luau` string without `code`, preserves quotes/backticks/newlines, and defaults format:'json'", async () => {
		const dir = tempDir("gizmo-cm-");
		try {
			const seen: { name: string; args: Record<string, unknown> }[] = [];
			const inner = makeFakeInner((name, args) => {
				seen.push({ name, args });
				return {
					content: [{ type: "text", text: "ok" }],
					structuredContent: { ok: true, value: { echoed: args.code }, logs: [] },
				};
			});
			const svc = codeModeService(inner, { spillStore: new SpillStore() });
			const trickyLuau = 'local s = `hi "quoted" \\\\ ${1}`\nreturn s';
			const res = await svc.call("execute", { luau: trickyLuau });
			assert.equal(res.isError, undefined);
			assert.equal(seen.length, 1);
			assert.equal(seen[0]!.name, "run_luau");
			assert.equal(seen[0]!.args.code, trickyLuau);
			assert.equal(seen[0]!.args.format, "json");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("freezes `luau` map inside JS and attaches images only when returned (and never on error)", async () => {
		const dir = tempDir("gizmo-cm-img-");
		try {
			const inner = makeFakeInner((name) => {
				if (name === "screenshot_ui") {
					return {
						content: [
							{ type: "text", text: "captured" },
							{ type: "image", data: Buffer.from("fake-png").toString("base64"), mimeType: "image/png" },
						],
					};
				}
				return { content: [{ type: "text", text: "ok" }] };
			});
			const svc = codeModeService(inner, { spillStore: new SpillStore() });

			// Unreturned image is NOT attached
			const r1 = await svc.call("execute", {
				luau: { A: "return 1" },
				code: "const shot = await gizmo.screenshot_ui(); return { frozen: Object.isFrozen(luau), src: luau.A, gotImg: shot.images.length };",
			});
			assert.equal(r1.isError, undefined);
			assert.equal(r1.content.filter((b) => b.type === "image").length, 0);
			const t1 = r1.content[0]?.type === "text" ? r1.content[0].text : "";
			assert.ok(t1.includes('"frozen":true'));

			// Returned image IS attached
			const r2 = await svc.call("execute", {
				code: "return await gizmo.screenshot_ui();",
			});
			assert.equal(r2.content.filter((b) => b.type === "image").length, 1);

			// Error attaches ZERO images
			const r3 = await svc.call("execute", {
				code: 'await gizmo.screenshot_ui(); throw new Error("boom");',
			});
			assert.equal(r3.isError, true);
			assert.equal(r3.content.filter((b) => b.type === "image").length, 0);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("answers help in one go for most tools, and says when there is more", () => {
		for (const tool of pluginTools) {
			const short = searchCatalog(pluginTools, tool.name);
			assert.ok(short.length <= 2_000, `${tool.name} help is ${short.length} chars`);
			assert.ok(searchCatalog(pluginTools, tool.name, true).length + 60 >= short.length);
		}
		assert.match(searchCatalog(pluginTools, "build"), /EditableMesh/);
		assert.match(searchCatalog(pluginTools, "profile_scripts"), /full:true/);
	});

	function serve(tools: readonly Tool[], onCall: (name: string, args: Record<string, unknown>) => CallToolResult) {
		const calls: { name: string; args: Record<string, unknown> }[] = [];
		const inner: ToolService = {
			list: () => [...tools],
			call: async (name, args) => {
				calls.push({ name, args });
				return onCall(name, args);
			},
			onChanged: () => {},
			offChanged: () => {},
		};
		const service = codeModeService(inner);
		const run = async (code: string) => {
			const result = await service.call("execute", { code });
			return result.content.map((block) => (block.type === "text" ? block.text : block.type)).join("\n");
		};
		return { calls, run };
	}
	const ok = (): CallToolResult => ({ content: [{ type: "text", text: "ok" }] });

	it("stops a misspelled argument before Studio ignores it", async () => {
		const { calls, run } = serve(pluginTools, ok);
		assert.match(await run('return gizmo.get_tree({ path: "Workspace" });'), /gizmo\.get_tree has no "path"\. Use get_tree\(\{.*root\?/);
		assert.match(await run("return gizmo.run_luau({});"), /needs "code"/);
		assert.match(await run('return gizmo.get_logs({ severity: "warning" });'), /can't take severity: "warning"/);
		assert.equal(calls.length, 0);
		await run('return gizmo.search_scripts({ pattern: "x", context: "server", player: 1 });');
		assert.equal(calls.length, 1);
	});

	it("returns query results as data, from a running playtest too", async () => {
		const live = pluginTools.map((tool) => (tool.name === "query" ? queryTool("query") : tool));
		const { calls, run } = serve(live, () => ({
			content: [{ type: "text", text: "returned: ..." }],
			structuredContent: { ok: true, value: { total: 3 }, logs: [] },
		}));
		assert.equal(await run('return (await gizmo.query({ class: "Part", context: "server" })).data.total;'), "3");
		assert.equal(calls[0]!.name, "run_luau");
		assert.equal(calls[0]!.args.context, "server");
		assert.equal(calls[0]!.args.format, "json");
	});

	it("answers with the last call when a script forgets to return", async () => {
		const { run } = serve(pluginTools, ok);
		assert.equal(await run("await gizmo.get_tree({});"), "(no `return`; the last call, get_tree, gave this)\n\nok");
	});

	it("points a builder at the build rules once", async () => {
		const { run } = serve(pluginTools, ok);
		const build = `return gizmo.run_luau({ code: 'gizmo.Make("Part", {}, workspace)' });`;
		assert.match(await run(build), /help\("build"\)/);
		assert.equal(await run(build), "ok");
	});
});
