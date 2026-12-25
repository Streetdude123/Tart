import assert from "node:assert/strict";
import { it } from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { newQuickJSWASMModule } from "quickjs-emscripten";
import { Sandbox } from "./sandbox.js";
import { RunState } from "./thread.js";

it("keeps nothing of the scripts it ran", async () => {
	setFlagsFromString("--expose-gc");
	const collect = runInNewContext("gc") as () => void;
	const memories: WeakRef<object>[] = [];
	const run = async (code: string) => {
		const quickJs = await newQuickJSWASMModule();
		memories.push(new WeakRef(quickJs.getWasmMemory()));
		const { returned, error } = await new Sandbox(quickJs, () => {}).run({ code, limit: 100, tools: "", state: new RunState().buffer });
		return returned?.packed ?? error;
	};
	assert.equal(await run("return 1"), "1");
	// This one makes the heap grow while a job runs.
	assert.equal(await run("await null; const rows = []; for (let i = 0; i < 400_000; i++) rows.push({ i }); return rows.length"), "400000");
	assert.match((await run("const f = () => f(); f();"))!, /stack overflow/);
	assert.match((await run("setTimeout(() => {}, 60_000); throw new Error('no');"))!, /no/);
	await new Promise((resolve) => setTimeout(resolve, 100));
	collect();
	await new Promise((resolve) => setTimeout(resolve, 10));
	collect();
	const alive = memories.filter((memory) => memory.deref()).length;
	assert.ok(alive <= 1, `${alive} of ${memories.length} still held`);
});
