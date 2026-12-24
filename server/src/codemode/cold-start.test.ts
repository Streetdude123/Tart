import assert from "node:assert/strict";
import { it } from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { Deadline } from "./deadline.js";
import { QuickJsExecutor } from "./executor.js";

it("keeps nothing of the scripts it ran, even of calls that arrived before the first sandbox was ready", async () => {
	setFlagsFromString("--expose-gc");
	const collect = runInNewContext("gc") as () => void;
	const made: WeakRef<object>[] = [];
	const wasm = (globalThis as unknown as { WebAssembly: { instantiate: unknown } }).WebAssembly;
	const instantiate = wasm.instantiate as (...args: unknown[]) => Promise<{ instance: object }>;
	wasm.instantiate = async (...args: unknown[]) => {
		const result = await instantiate(...args);
		made.push(new WeakRef(result.instance ?? result));
		return result;
	};
	const executor = new QuickJsExecutor();
	executor.prepare();
	const run = (code: string) => executor.execute(code, { deadline: new Deadline(20_000), invoke: async () => ({ value: null }) });
	assert.deepEqual((await Promise.all([run("return 1"), run("return 2")])).map(({ value }) => value), [1, 2]);
	// This one makes the heap grow while a job runs.
	assert.equal((await run("await null; const rows = []; for (let i = 0; i < 400_000; i++) rows.push({ i }); return rows.length")).value, 400_000);
	assert.match((await run("const f = () => f(); f();")).error!, /stack overflow/);
	await new Promise((resolve) => setTimeout(resolve, 100));
	collect();
	await new Promise((resolve) => setTimeout(resolve, 10));
	collect();
	const alive = made.filter((instance) => instance.deref()).length;
	assert.ok(made.length >= 5 && alive <= 1, `${alive} of ${made.length} still held`);
});
