import assert from "node:assert/strict";
import { it } from "node:test";
import { getQuickJS } from "quickjs-emscripten";
import { Deadline } from "./deadline.js";
import { QuickJsExecutor } from "./executor.js";

// In a file of its own because QuickJS loads once per process, and the leak is in calls that arrive during that load.
it("disposes every sandbox but the spare when calls arrive before QuickJS has loaded", async () => {
	let live = 0;
	const counted = getQuickJS().then((quickJs) => {
		const newRuntime = quickJs.newRuntime.bind(quickJs);
		quickJs.newRuntime = (options) => {
			const runtime = newRuntime(options);
			const dispose = runtime.dispose.bind(runtime);
			live += 1;
			runtime.dispose = () => {
				live -= 1;
				dispose();
			};
			return runtime;
		};
	});
	const executor = new QuickJsExecutor();
	executor.prepare();
	await new Promise((resolve) => setImmediate(resolve));
	const once = () => executor.execute("return 1", { deadline: new Deadline(5_000), invoke: async () => ({ value: null }) });
	await Promise.all([once(), once()]);
	await counted;
	await once();
	await new Promise((resolve) => setTimeout(resolve, 50));
	assert.equal(live, 1);
});

it("lets go of a sandbox whose script made the heap grow", async () => {
	const executor = new QuickJsExecutor();
	const code = "await null; const rows = []; for (let i = 0; i < 400_000; i++) rows.push({ i }); return rows.length";
	const result = await executor.execute(code, { deadline: new Deadline(20_000), invoke: async () => ({ value: null }) });
	assert.equal(result.value, 400_000);
	await new Promise((resolve) => setTimeout(resolve, 50));
});
