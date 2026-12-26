// Automated 1:1 parity & security test suite for Tart Code Mode (QuickJS WASM).
// Run: node server/scripts/test-codemode.mjs

import assert from "node:assert/strict";
import { codeModeService } from "../dist/codemode/service.js";
import { inWindows } from "../dist/codemode/stand-in.js";

const FAKE_PNG_B64 = Buffer.from("fake-png-binary-payload-1234567890").toString("base64");

function makeMockService(initialTools, handler) {
	let tools = initialTools;
	const listeners = new Set();
	return {
		list: async () => tools,
		call: async (name, args, onProgress) => handler(name, args, onProgress),
		onChanged: (l) => void listeners.add(l),
		offChanged: (l) => void listeners.delete(l),
		_setTools(next) {
			tools = next;
			for (const l of listeners) l();
		},
	};
}

async function runTests() {
	let passed = 0;
	const test = async (name, fn) => {
		try {
			await fn();
			passed += 1;
			console.log(`PASS: ${name}`);
		} catch (err) {
			console.error(`FAIL: ${name}`);
			throw err;
		}
	};

	const baseTools = [
		{ name: "tart_status", description: "Reports Tart server status.", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
		{
			name: "get_tree",
			description: "List instances in the place. Supports depth and class filters.",
			inputSchema: {
				type: "object",
				properties: {
					path: { type: "string", description: "Root path" },
					depth: { type: "number", description: "Max depth" },
					retryKey: { type: "string", description: "Retry key" },
					ifRevision: { type: "string", description: "Conditional revision" },
				},
			},
			annotations: { readOnlyHint: true, idempotentHint: true },
		},
		{
			name: "run_luau",
			description: "Run Luau in Studio. Supports tart.Rows, tart.Find.",
			inputSchema: {
				type: "object",
				properties: {
					code: { type: "string", description: "Luau source" },
					context: { type: "string", enum: ["plugin", "server", "client"], description: "Execution context" },
				},
				required: ["code"],
			},
		},
		{ name: "playtest", description: "Playtests.", inputSchema: { type: "object", properties: { action: { type: "string" } } } },
		{
			name: "screenshot_ui",
			description: "Capture a screenshot of a ScreenGui.",
			inputSchema: {
				type: "object",
				properties: { path: { type: "string" } },
				required: ["path"],
			},
		},
		{
			name: "apply_fix",
			description: "Write a fix to disk and Studio.",
			inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
			annotations: { destructiveHint: true },
		},
	];

	let callLog = [];
	const mock = makeMockService(baseTools, async (name, args, onProgress) => {
		if (name === "run_luau" && args.code === "tart.Shot() error('x')") {
			return { content: [{ type: "text", text: "error: x" }, { type: "image", data: FAKE_PNG_B64, mimeType: "image/png" }], isError: true };
		}
		callLog.push({ name, args });
		if (name === "tart_status") {
			return { content: [{ type: "text", text: "connected: Place1" }] };
		}
		if (name === "playtest") {
			return { content: [{ type: "text", text: "Playtest running." }], structuredContent: { open: true } };
		}
		if (name === "get_tree") {
			return {
				content: [{ type: "text", text: JSON.stringify({ root: args.path ?? "game", count: 42 }) }],
				structuredContent: { root: args.path ?? "game", count: 42 },
			};
		}
		if (name === "run_luau") {
			if (args.code === "boom") {
				return { content: [{ type: "text", text: "Luau error: nil index" }], isError: true };
			}
			if (args.code === "progress") {
				onProgress?.({ progress: 1, total: 2, message: "halfway" });
				await new Promise((r) => setTimeout(r, 30));
				onProgress?.({ progress: 2, total: 2, message: "done" });
			}
			return {
				content: [
					{ type: "text", text: JSON.stringify({ ran: args.code, context: args.context ?? "plugin" }) },
				],
			};
		}
		if (name === "screenshot_ui") {
			return {
				content: [
					{ type: "text", text: "[wrote the image to /tmp/ui.png]" },
					{ type: "image", data: FAKE_PNG_B64, mimeType: "image/png" },
				],
			};
		}
		return { content: [{ type: "text", text: `unknown ${name}` }], isError: true };
	});

	const svc = codeModeService(inWindows(mock), { disabledTools: new Set(["apply_fix"]) });

	await test("exposes 1 meta-tool (execute) with folded tart.help and hides disabled tools", async () => {
		const tools = await svc.list();
		assert.deepEqual(
			tools.map((t) => t.name),
			["execute"],
		);
		assert.ok(tools[0].description.includes("help("));
		assert.ok(tools[0].description.includes("get_tree"));
		assert.ok(tools[0].description.includes("run_luau("));
		assert.ok(!tools[0].description.includes("apply_fix"));
		assert.equal(tools[0]._meta?.["anthropic/alwaysLoad"], true);
	});

	await test("tart.help() inside execute returns full parameter docs and blocks disabled tools", async () => {
		const res = await svc.call("execute", {
			code: `
				const docs = await tart.help("run_luau");
				const blocked = await tart.help("apply_fix");
				return { docs: docs.text, blocked: blocked.text };
			`,
		});
		assert.equal(res.isError, undefined, res.content?.[0]?.text);
		assert.ok(res.content[0].text.includes("tart.run_luau({code"));
		assert.ok(res.content[0].text.includes("context?:'plugin'|'server'"));
		assert.ok(res.content[0].text.includes('No tool matches \\"apply_fix\\"'));
	});

	await test("run_luau takes its code under execute's name for it too", async () => {
		const res = await svc.call("execute", { code: 'return (await tart.run_luau({ luau: "return 1", context: "client" })).data;' });
		assert.equal(res.content[0].text, '{"ran":"return 1","context":"client"}');
	});

	await test("payload deduplication omits duplicate text/structuredContent when JSON data is parsed", async () => {
		const res = await svc.call("execute", {
			code: `
				const tree = await tart.get_tree({ path: "Workspace" });
				return { keys: Object.keys(tree).sort(), count: tree.data.count };
			`,
		});
		assert.equal(res.isError, undefined);
		assert.ok(res.content[0].text.includes('"keys":["data"]'));
		assert.ok(res.content[0].text.includes('"count":42'));
	});

	await test("a reply of data has its words too, which returning it leaves out", async () => {
		const res = await svc.call("execute", { code: `const started = await tart.playtest({ action: "start" }); return [started, started.text, (await tart.get_tree({ path: "A" })).text];` });
		assert.equal(res.content[0].text, '[{"open":true},"Playtest running.","{\\"root\\":\\"A\\",\\"count\\":42}"]');
	});

	await test("hybrid mode exposes execute alongside direct core tools", async () => {
		const hybridSvc = codeModeService(inWindows(mock), { hybrid: true, disabledTools: new Set(["apply_fix"]) });
		const tools = await hybridSvc.list();
		assert.deepEqual(
			tools.map((t) => t.name),
			["execute", "playtest", "query", "run_luau"],
		);
		const direct = await hybridSvc.call("run_luau", { code: "hello" });
		assert.equal(direct.isError, undefined);
		assert.ok(direct.content[0].text.includes('"ran":"hello"'));
	});

	await test("execute chains async calls, Promise.all, TS syntax and console.log", async () => {
		callLog = [];
		const res = await svc.call("execute", {
			code: `
				const [tree, a, b]: [any, any, any] = await Promise.all([
					tart.get_tree({ path: "Workspace", depth: 2 }),
					tart.run_luau({ code: "step1" }),
					tart.run_luau({ code: "step2", context: "server" }),
				]);
				const status = await tart.status();
				console.log("count is", tree.data.count);
				return { count: tree.data.count, a: a.data.ran, b: b.data.context, status: status.text };
			`,
		});
		assert.equal(res.isError, undefined, res.content?.[0]?.text);
		const text = res.content[0].text;
		assert.ok(text.includes("[console]\ncount is 42"));
		assert.ok(text.includes('"count":42'));
		assert.ok(text.includes('"a":"step1"'));
		assert.ok(text.includes('"b":"server"'));
		assert.ok(text.includes('"status":"connected: Place1"'));
	});

	await test("ImageContent side-channel bubbles PNG natively without exposing base64 to JS", async () => {
		const res = await svc.call("execute", {
			code: `
				const shot = await tart.screenshot_ui({ path: "StarterGui.HUD" });
				return { image: shot.images[0], imageCount: shot.images.length, hasBase64: JSON.stringify(shot).includes("${FAKE_PNG_B64.slice(0, 12)}") };
			`,
		});
		assert.equal(res.isError, undefined);
		assert.equal(res.content.length, 2);
		assert.equal(res.content[0].type, "text");
		assert.ok(res.content[0].text.includes('"imageCount":1'));
		assert.ok(res.content[0].text.includes('"hasBase64":false'));
		assert.equal(res.content[1].type, "image");
		assert.equal(res.content[1].data, FAKE_PNG_B64);
		assert.equal(res.content[1].mimeType, "image/png");
	});

	await test("pictures of the call that failed the script are shown, and those of calls that worked aren't", async () => {
		const res = await svc.call("execute", { code: `await tart.screenshot_ui({ path: "a" }); await tart.run_luau({ code: "tart.Shot() error('x')" });` });
		assert.equal(res.isError, true);
		assert.deepEqual(res.content.map(({ type }) => type), ["text", "image"]);
		const other = await svc.call("execute", { code: `await tart.run_luau({ code: "tart.Shot() error('x')" }).catch(() => {}); throw new Error("something else");` });
		assert.deepEqual(other.content.map(({ type }) => type), ["text"], "a caught failure's pictures came with another error");
	});

	await test("disabled tools cannot be invoked inside execute", async () => {
		const res = await svc.call("execute", { code: `return await tart.apply_fix({ path: "foo" });` });
		assert.equal(res.isError, true);
		assert.ok(res.content[0].text.includes('tart has no apply_fix()'));
	});

	await test("inner tool isError throws inside QuickJS and is catchable", async () => {
		const res = await svc.call("execute", {
			code: `
				try {
					await tart.run_luau({ code: "boom" });
					return { caught: false };
				} catch (err) {
					return { caught: true, msg: err.message };
				}
			`,
		});
		assert.equal(res.isError, undefined);
		assert.ok(res.content[0].text.includes('"caught":true'));
		assert.ok(res.content[0].text.includes("nil index"));
	});

	await test("progress notifications forward with tool prefix", async () => {
		const updates = [];
		const res = await svc.call(
			"execute",
			{ code: `return (await tart.run_luau({ code: "progress" })).data;` },
			(u) => updates.push(u),
		);
		assert.equal(res.isError, undefined);
		assert.equal(updates.length, 2);
		assert.equal(updates[0].message, "[run_luau] halfway");
		assert.equal(updates[1].message, "[run_luau] done");
	});

	await test("QuickJS WASM sandbox blocks host globals", async () => {
		const probe = await svc.call("execute", {
			code: `return { process: typeof process, require: typeof require, fetch: typeof fetch };`,
		});
		assert.equal(probe.isError, undefined);
		assert.ok(probe.content[0].text.includes('"process":"undefined"'));
		assert.ok(probe.content[0].text.includes('"require":"undefined"'));
		assert.ok(probe.content[0].text.includes('"fetch":"undefined"'));
	});

	await test("multi-place sessions stay O(1) in tools/list and route via tart.place()", async () => {
		const multiTools = [
			{ name: "tart_status", description: "Status", inputSchema: { type: "object", properties: {} } },
			{ name: "PlaceA__get_tree", description: "Tree", inputSchema: { type: "object", properties: { path: { type: "string" } } } },
			{ name: "PlaceB__get_tree", description: "Tree", inputSchema: { type: "object", properties: { path: { type: "string" } } } },
		];
		const multiMock = makeMockService(multiTools, async (name, args) => ({
			content: [{ type: "text", text: JSON.stringify({ target: name, path: args.path }) }],
		}));
		const multiSvc = codeModeService(inWindows(multiMock));
		assert.ok(!JSON.stringify(await multiSvc.list()).includes("PlaceA"));

		const res = await multiSvc.call("execute", {
			code: `
				const places = await tart.places();
				const a = await tart.place("PlaceA").get_tree({ path: "Workspace" });
				const b = await tart.place("PlaceB").get_tree({ path: "Lighting" });
				return { places, a: a.data, b: b.data };
			`,
		});
		assert.equal(res.isError, undefined, res.content?.[0]?.text);
		assert.ok(res.content[0].text.includes('"places":["PlaceA","PlaceB"]'));
		assert.ok(res.content[0].text.includes('"target":"PlaceA__get_tree"'));
		assert.ok(res.content[0].text.includes('"target":"PlaceB__get_tree"'));
	});

	console.log(`\nAll ${passed} Code Mode parity tests passed.`);
}

runTests().catch((err) => {
	console.error(err);
	process.exit(1);
});
