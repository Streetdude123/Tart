import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Script } from "node:vm";
import { getQuickJS, type QuickJSHandle } from "quickjs-emscripten";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { RequestLimits, untilAborted, type CallLimits } from "../limits.js";
import { runPlaytestOnce } from "../playtest-run.js";
import { markCleanup } from "./cleanup.js";
import { dice } from "./dice.js";
import { QuickJsExecutor } from "./executor.js";
import { pluginTools } from "./plugin-tools.js";
import { codeModeService } from "./service.js";
import { inWindows } from "./stand-in.js";

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const text = (value: string): CallToolResult => ({ content: [{ type: "text", text: value }] });

const executor = new QuickJsExecutor();

/** Runs a script whose caller gives up while the call named `cancelDuring` runs. Every call takes 20ms and stops when told to. */
async function runCancelled(code: string, cancelDuring: string | undefined, timeoutMs = 60_000) {
	const started: string[] = [];
	const finished: string[] = [];
	const caller = new AbortController();
	const call = async (_name: string, args: Record<string, unknown>, _onProgress: unknown, limits?: CallLimits): Promise<CallToolResult> => {
		const label = String(args.code ?? args.action);
		started.push(label);
		if (label === cancelDuring) caller.abort();
		try {
			await untilAborted(wait(20), limits!.signal);
		} catch (err) {
			return { ...text((err as Error).message), isError: true };
		}
		finished.push(label);
		return text(label);
	};
	const service = codeModeService(inWindows({ list: async () => [...pluginTools], call, onChanged() {}, offChanged() {} }), { timeoutMs, executor });
	const startedAt = Date.now();
	const result = await service.call("execute", { code }, undefined, new RequestLimits(caller.signal));
	const ms = Date.now() - startedAt;
	const seen = started.length;
	await wait(60);
	assert.equal(started.length, seen, "a call started after the caller was told it ended");
	return { started, finished, ms, text: (result.content[0] as { text: string }).text, isError: result.isError };
}

const luau = (name: string) => `tart.run_luau({ code: "${name}", format: "text" })`;
const STOP = 'tart.playtest({ action: "stop" })';

describe("a cancelled execute", () => {
	it("starts none of the calls that were still to come", async () => {
		const { started, finished, text, isError, ms } = await runCancelled(`for (let i = 1; i <= 6; i++) await tart.run_luau({ code: "c" + i });`, "c2");
		assert.deepEqual([started, finished], [["c1", "c2"], ["c1"]]);
		assert.match(text, /The call was cancelled/);
		assert.ok(isError && ms < 1_000);
	});

	it("runs its cleanup, however that is written, and still nothing else", async () => {
		const scripts = [
			`try { await ${luau("a")}; await ${luau("b")}; } finally { await ${luau("tidy")}; await ${STOP}; }`,
			`try { await ${luau("a")}; await ${luau("b")}; } catch { await ${luau("b")}; } finally { await ${luau("tidy")}; await ${STOP}; } await ${luau("b")};`,
			`const tidy = async () => { await ${luau("tidy")}; await new Promise((r) => setTimeout(r, 5)); await ${STOP}; };
			 for (let i = 0; i < 2; i++) { try { try { await ${luau("a")}; } finally { if (i === 0) await tidy(); } } catch (e) { if (i) throw e; } }`,
			`await ${luau("a")}.then(() => ${luau("b")}).finally(async () => { await ${luau("tidy")}; await ${STOP}; });`,
			`const x: number = 1; try { await ${luau("a")}; await ${luau("b")}; } finally { await ${luau("tidy")}; await ${STOP}; }`,
		];
		for (const script of scripts) {
			const { started, finished } = await runCancelled(script, "a");
			assert.deepEqual([started, finished], [["a", "tidy", "stop"], ["tidy", "stop"]], script);
		}
	});

	it("doesn't cut short a cleanup that was already running", async () => {
		const { finished } = await runCancelled(`try { await ${luau("a")}; } finally { await ${STOP}; }`, "stop");
		assert.deepEqual(finished, ["a", "stop"]);
	});

	it("ends soon even if the script swallows the news", async () => {
		const scripts = [
			`for (;;) { try { await ${luau("a")}; } catch {} }`,
			`await ${luau("a")}.catch(() => {}); for (;;) {}`,
			`await ${luau("a")}.catch(() => {}); for (;;) { try { await new Promise((r) => setTimeout(r, 1)); } catch {} }`,
			`await ${luau("a")}.catch(() => {}); await new Promise(() => {});`,
		];
		for (const script of scripts) {
			const { started, ms, text } = await runCancelled(script, "a");
			assert.deepEqual(started, ["a"], script);
			assert.match(text, /The call was cancelled.*may not have run.*: run_luau$/);
			assert.ok(ms < 1_500, `${ms}ms: ${script}`);
		}
	});
});

describe("an execute that runs out of time", () => {
	it("cleans up from a loop that sleeps or polls, and says it timed out", async () => {
		for (const pause of ["await new Promise((r) => setTimeout(r, 30));", "await new Promise((r) => setTimeout(r, 60_000));", `await ${luau("poll")}; await new Promise((r) => setTimeout(r, 30));`]) {
			const { started, finished, text } = await runCancelled(`try { for (;;) { ${pause} } } finally { await ${STOP}; }`, undefined, 200);
			assert.equal(finished.at(-1), "stop", pause);
			assert.equal(started.filter((label) => label === "stop").length, 1);
			assert.match(text, /timed out after 200ms/);
		}
	});

	it("starts a call at once while the script computes on, and none that is made too late", async () => {
		const { started, text } = await runCancelled(`${luau("early")}; for (const end = Date.now() + 300; Date.now() < end; ); ${luau("late")};`, undefined, 200);
		assert.deepEqual(started, ["early"]);
		assert.match(text, /timed out after 200ms/);
	});
});

it("an execute waits for a call its script forgot to await", async () => {
	const { finished, text } = await runCancelled(`${luau("a")}.then(() => ${luau("b")}); return "done";`, undefined);
	assert.deepEqual(finished, ["a", "b"]);
	assert.equal(text, "done");
});

it("a cancelled playtest run stops the playtest and runs no further step", async () => {
	for (const during of ["start", "server"]) {
		const started: string[] = [];
		const caller = new AbortController();
		const call = async (_name: string, args: Record<string, unknown>, _onProgress: unknown, limits?: CallLimits) => {
			if (limits!.signal.aborted) return { ...text("cancelled"), isError: true };
			const label = String(args.code ?? args.action);
			started.push(label);
			if (label === during) caller.abort();
			return limits!.signal.aborted ? { ...text("cancelled"), isError: true } : text("ok");
		};
		await runPlaytestOnce({ call }, "playtest", { action: "run", server: "server", client: "client", logs: true }, undefined, new RequestLimits(caller.signal));
		assert.deepEqual(started, during === "start" ? ["start", "stop"] : ["start", "server", "stop"]);
	}
});

describe("markCleanup", async () => {
	const vm = (await getQuickJS()).newContext();
	const wrapped = (code: string) => `(function (__cleanup__, note) {\n${code}\n})`;
	const count = (marked: string) => marked.split("__cleanup__(1)").length - 1;
	const mark = (code: string) => markCleanup(wrapped(code), (source) => {
		const { error, value } = vm.evalCode(source) as { error?: QuickJSHandle; value?: QuickJSHandle };
		value?.dispose();
		return error?.consume((handle) => String((vm.dump(handle) as Error).message));
	});
	const run = (code: string) => {
		const depths: number[] = [];
		let depth = 0;
		const main = new Script(mark(code)).runInThisContext() as (cleanup: (change: number) => void, note: () => void) => unknown;
		const result = main((change) => void (depth += change), () => depths.push(depth));
		assert.equal(depth, 0);
		return { result, depths };
	};

	it("finds the blocks and only the blocks, and changes nothing the script computes", () => {
		assert.deepEqual(run("try { note(); } finally { note(); try { note() } finally /* why { */ { note(); } note(); } note(); return 1"), { result: 1, depths: [0, 1, 1, 2, 1, 0] });
		assert.deepEqual(run("for (const x of [1, 2]) { try { continue } finally { if (x === 2) { note(); return `a${{ b: `}${x}` }.b}` } } }"), { result: "a}2", depths: [1] });
		assert.deepEqual(run("let n = 1; const s = n++ / 2; const t = 'a/b'; if (n) /'/.test(t); try {} finally { note(); if (n) /}/.test(t) } note(); return s + t"), { result: "0.5a/b", depths: [1, 0] });
		for (const code of [
			"return 'finally { x' + \"finally { \\\" }\" + `finally { \\` ${'finally {'} }`",
			"// finally {\n/* finally { */ return 1",
			"return [/finally {/.test('finally {'), /[/}]finally {/.source, 8 / 2 / 1, 'a'.length / 1]",
			"let n = 1; return n++ / 2 + '/' + 'finally { x }'",
			"const o = { finally: 1, finally2() { return 2 } }; return [o.finally, o.finally2()]",
		]) assert.equal(mark(code), wrapped(code));
		assert.equal(mark("try {\n} finally {\n}\n").split("\n").length, 6);
	});

	it("leaves every script computing what it did, whatever surrounds its cleanup", () => {
		const rolls = dice(7);
		const texts = ["1", "'}'", '"finally {"', "`}${ `{` }finally { }`", "/[}/]finally {/.source", "/'/.source", "(n++ / 2)", "{ a: { b: 1 } }.a", "(() => { try { return 1 } finally { n++ } })()", "[1, 2].map((x) => { return x / 2 / 1 })", "class { static a = '}'; b() { return 1 } }.a"];
		const value = () => `(${rolls.pick(texts)})`;
		const statement = (depth: number): string => {
			const inside = () => Array.from({ length: Math.floor(rolls.next() * 3) }, () => statement(depth - 1)).join(rolls.pick(["\n", " "]));
			const plain = [
				() => `out.push(${value()});`, () => "// } finally {\n", () => "/* finally { ' */", () => `if (n) /["'\`}]/.test('x');`, () => "n++;", () => `{ let x = ${value()}; out.push(x) }`,
			];
			const nested = [
				() => `try { ${inside()} } finally { note(); ${inside()} }`,
				() => `try { ${inside()} throw ${value()} } catch { ${inside()} } finally // {\n { note(); ${inside()} }`,
				() => `a${depth}: for (const i of [1, 2]) { try { ${inside()} continue a${depth}; } finally { note(); ${inside()} ${rolls.pick(["", `break a${depth};`])} } }`,
				() => `if (n % 2) { ${inside()} } else { ${inside()} }`,
				() => `switch (n % 2) { case 0: { ${inside()} } default: ${inside()} }`,
			];
			return rolls.pick(depth > 0 ? [...plain, ...nested, ...nested] : plain)();
		};
		let blocks = 0;
		for (let round = 0; round < 50; round++) {
			const code = `let n = ${round}; const out = [];\n${statement(3)}\n${statement(3)}\nreturn JSON.stringify([n, out]);`;
			const plain = (new Script(wrapped(code)).runInThisContext() as (...args: unknown[]) => unknown)(undefined, () => {});
			const { result, depths } = run(code);
			assert.equal(result, plain, code);
			assert.ok(depths.every((depth) => depth > 0), `${depths}\n${mark(code)}`);
			blocks += count(mark(code));
		}
		assert.ok(blocks > 60, `only ${blocks} blocks`);
	});
});
