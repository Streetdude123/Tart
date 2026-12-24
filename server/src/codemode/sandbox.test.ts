import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { runPlaytestOnce } from "../playtest-run.js";
import { withErrorHint } from "./error-hints.js";
import { Deadline } from "./deadline.js";
import { QuickJsExecutor } from "./executor.js";

function run(code: string, timeoutMs = 5_000) {
	return new QuickJsExecutor().execute(code, { deadline: new Deadline(timeoutMs), invoke: async () => ({ value: {} }) });
}

describe("sandbox timers", () => {
	it("waits, passes args, and fires in delay order", async () => {
		const startedAt = Date.now();
		const result = await run(`
			const order = [];
			setTimeout((name) => order.push(name), 60, "late");
			setTimeout((name) => order.push(name), 10, "early");
			await new Promise((resolve) => setTimeout(resolve, 120));
			return order;`);
		assert.equal(result.error, undefined);
		assert.deepEqual(result.value, ["early", "late"]);
		assert.ok(Date.now() - startedAt >= 110);
	});

	it("clearTimeout cancels, and a throwing callback is logged without ending the script", async () => {
		const result = await run(`
			let fired = false;
			clearTimeout(setTimeout(() => { fired = true; }, 5));
			setTimeout(() => { throw new Error("boom"); }, 5);
			await new Promise((resolve) => setTimeout(resolve, 40));
			return fired;`);
		assert.equal(result.value, false);
		assert.ok(result.logs.some((line) => line.includes("boom")));
	});

	it("drops leftover timers on return and still enforces the deadline", async () => {
		const leftover = await run("setTimeout(() => {}, 30); return 1;");
		assert.equal(leftover.value, 1);
		await new Promise((resolve) => setTimeout(resolve, 60));

		const tooLong = await run("await new Promise((resolve) => setTimeout(resolve, 60000));", 100);
		assert.match(tooLong.error ?? "", /timed out after 100ms/);
	});
});

describe("tool arguments", () => {
	it("are refused by name when they can't be sent, before any tool runs", async () => {
		const sent: unknown[] = [];
		const attempt = async (args: string) => {
			const invoke = async (_name: string, given: Record<string, unknown>) => (sent.push(given), { value: null });
			return (await new QuickJsExecutor().execute(`return gizmo.query(${args});`, { deadline: new Deadline(5_000), invoke })).error;
		};
		assert.match((await attempt("() => 1"))!, /takes a single options object, not a function/);
		assert.match((await attempt("null"))!, /takes a single options object, not null/);
		assert.match((await attempt("{ root: () => 1 }"))!, /gizmo\.query\(\) can't send "root": it is a function/);
		assert.match((await attempt("{ root: Promise.resolve(1) }"))!, /can't send "root": it is a promise, so await it first/);
		assert.match((await attempt("{ roots: [NaN] }"))!, /can't send "0": it is NaN/);
		assert.match((await attempt("(() => { const a = { b: {} }; a.b.c = a; return a; })()"))!, /can't send "c": it contains itself/);
		assert.match((await attempt("{ count: 1n }"))!, /can't send "count": it is a bigint/);
		assert.equal(sent.length, 0);
		assert.equal(await attempt("(() => { const shared = {}; return { a: shared, b: [shared], root: undefined }; })()"), undefined);
		assert.equal(await attempt(""), undefined);
		assert.deepEqual(sent, [{ a: {}, b: [{}] }, {}]);
	});
});

describe("the deadline", () => {
	const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

	it("counts the script's own time, not the time its tools are allowed", async () => {
		const deadline = new Deadline(150);
		const result = await new QuickJsExecutor().execute("await gizmo.slow(); return 'done';", {
			deadline,
			invoke: async () => {
				const running = deadline.startTool(1_000);
				await wait(300);
				running.end();
				return { value: null };
			},
		});
		assert.equal(result.value, "done");
	});

	it("isn't given back by a tool call, so a loop that polls still ends", async () => {
		const deadline = new Deadline(200);
		const startedAt = Date.now();
		const result = await new QuickJsExecutor().execute("for (;;) { await gizmo.status(); await new Promise((r) => setTimeout(r, 20)); }", {
			deadline,
			invoke: async () => {
				deadline.startTool(1_000).end();
				return { value: null };
			},
		});
		assert.match(result.error ?? "", /timed out after 200ms/);
		assert.ok(Date.now() - startedAt < 2_000);
	});
});

describe("a script that goes wrong", () => {
	const broken = /stopped where it was, without reaching its `finally`/;

	it("can recurse without end, before or after a call, and still clean up", async () => {
		for (const first of ["", "await gizmo.status(); "]) {
			const result = await run(`${first}const f = (list) => list.map(() => f(list)); try { f([1]); } finally { await gizmo.status(); console.log("tidied"); }`);
			assert.deepEqual([result.error, result.logs], ["InternalError: stack overflow", ["tidied"]]);
		}
	});

	it("ends alone when it uses up Node's own stack or all its memory", async () => {
		const executor = new QuickJsExecutor();
		const execute = (code: string) => executor.execute(code, { deadline: new Deadline(5_000), invoke: async () => ({ value: {} }) });
		const other = execute("await new Promise((r) => setTimeout(r, 300)); return 'fine';");
		const deep = "let a = []; for (let i = 0; i < 300000; i++) a = [a]; JSON.stringify(a);";
		assert.match((await execute(deep)).error!, broken);
		assert.match((await execute(`await gizmo.status(); ${deep}`)).error!, broken);
		assert.match((await execute("const a = []; for (;;) a.push([a.length]);")).error!, /out of memory/);
		assert.equal((await execute("return 1;")).value, 1);
		assert.equal((await other).value, "fine");
	});

	it("can't hold the server up for as long as its tools may take", async () => {
		const deadline = new Deadline(60_000);
		const startedAt = Date.now();
		const result = await new QuickJsExecutor().execute("while (!gizmo.status().text) {}", {
			deadline,
			invoke: async () => {
				deadline.startTool(60_000);
				return { value: null };
			},
		});
		assert.match(result.error!, /computed for 10s without awaiting anything/);
		assert.ok(Date.now() - startedAt < 13_000);
	});

	it("is told when it forgets to await in a loop", async () => {
		const result = await run("const calls = []; for (let i = 0; i < 6000; i++) calls.push(gizmo.status()); return (await Promise.all(calls)).length;", 20_000);
		assert.match(result.error!, /5000 gizmo calls are still waiting/);
	});
});

describe("withErrorHint", () => {
	it("explains known failures once and leaves others alone", () => {
		const hung = withErrorHint("server:\nerror: the snippet was still running after 20s and was cancelled");
		assert.match(hung, /^hint: .*GetPlayers/);
		assert.equal(withErrorHint(hung), hung);
		assert.match(withErrorHint("error: waitUntil: Requested module experienced an error while loading"), /must start with `return`/);
		assert.equal(withErrorHint("TypeError: not a function"), "TypeError: not a function");
	});

	it("ignores the same text inside unrelated Studio logs", () => {
		const noise = "error: nope\n18:42:34 [error] Requested module experienced an error while loading";
		assert.equal(withErrorHint(noise), noise);
	});

	it("matches the sandbox's real undefined-variable error", async () => {
		const result = await run("return workspace.Name;");
		assert.match(withErrorHint(result.error ?? ""), /^hint: That is Luau/);
	});

	it("nudges common Code Mode mistakes from real QuickJS errors", async () => {
		const luauSyntax = "local x = 1\nreturn x";
		const syntaxRes = await run(luauSyntax);
		assert.match(withErrorHint(syntaxRes.error ?? "", { code: luauSyntax }), /^hint: That looks like Luau/);

		const unprefixed = await run("return await run_luau({ code: 'return 1' });");
		assert.match(
			withErrorHint(unprefixed.error ?? "", { tools: ["run_luau", "query"] }),
			/^hint: Tools live on `gizmo`: call `await gizmo\.run_luau\(\.\.\.\)`/,
		);

		const camelUnprefixed = await run("return await runLuau({ code: 'return 1' });");
		assert.match(
			withErrorHint(camelUnprefixed.error ?? "", { tools: ["run_luau"] }),
			/^hint: Tools live on `gizmo`: call `await gizmo\.run_luau\(\.\.\.\)`/,
		);

		const missingLuau = await run("return await gizmo.run_luau({ code: luau });");
		assert.match(withErrorHint(missingLuau.error ?? ""), /^hint: `luau` is only defined/);

		const esmCode = "import fs from 'fs';\nreturn 1;";
		const esmRes = await run(esmCode);
		assert.match(withErrorHint(esmRes.error ?? "", { code: esmCode }), /^hint: `code` runs inside an async function body/);

		const unawaitedCode = "const res = gizmo.run_luau({ code: 'return 1' }); return res.data.value;";
		const unawaitedRes = await run(unawaitedCode);
		assert.match(withErrorHint(unawaitedRes.error ?? "", { code: unawaitedCode }), /^hint: Every `gizmo\.\*` call is async/);

		const jsonParseCode = "const res = await gizmo.run_luau({ code: 'return 1' }); return JSON.parse(res);";
		const jsonParseRes = await run(jsonParseCode);
		assert.match(withErrorHint(jsonParseRes.error ?? "", { code: jsonParseCode }), /^hint: Every `gizmo\.\*` call already parses JSON/);

		const nonObjArg = await run("return await gizmo.run_luau('return 1');");
		assert.match(nonObjArg.error ?? "", /takes a single options object, not a string/);

		assert.match(
			withErrorHint("missing required field: code", { toolName: "run_luau" }),
			/^hint: Call `await gizmo\.help\("run_luau"\)`/,
		);
	});
});

describe("playtest run timeout", () => {
	async function callsFor(args: Record<string, unknown>) {
		const calls: { name: string; args: Record<string, unknown> }[] = [];
		const service = {
			call: async (name: string, callArgs: Record<string, unknown>): Promise<CallToolResult> => {
				calls.push({ name, args: callArgs });
				return { content: [{ type: "text", text: "ok" }] };
			},
		};
		let progressCount = 0;
		const result = await runPlaytestOnce(service, "playtest", { server: "return 1", client: "return 1", ...args }, () => progressCount++);
		return { calls, result, progressCount };
	}

	it("gives both snippets 20s by default, or what was asked, and reports each step", async () => {
		const normal = await callsFor({});
		assert.deepEqual(normal.calls.filter((c) => c.name === "run_luau").map((c) => c.args.timeoutSeconds), [20, 20]);
		assert.equal(normal.progressCount, 3);
		const custom = await callsFor({ timeoutSeconds: 45 });
		assert.deepEqual(custom.calls.filter((c) => c.name === "run_luau").map((c) => c.args.timeoutSeconds), [45, 45]);
	});

	it("rejects a bad limit before starting a playtest", async () => {
		for (const timeoutSeconds of [0, 61, Number.NaN, "20"]) {
			const { calls, result } = await callsFor({ timeoutSeconds });
			assert.equal(result.isError, true);
			assert.equal(calls.length, 0);
		}
	});
});
