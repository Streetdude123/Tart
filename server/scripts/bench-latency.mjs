// What Gizmo itself adds to a call: no Studio, no network, a plugin that answers at once.
//
//   node scripts/bench-latency.mjs [dist folder] [--json]

import { resolve } from "node:path";
import { connectPlugin, sandbox, startClient } from "./harness.mjs";

const WARMUP = 20;
const ROUNDS = 150;
const THINK_MS = 5; // an agent never sends its next call the instant a reply lands
const COLD_STARTS = 8;

const CASES = {
	"1 call": 'return (await gizmo.run_luau({ code: "return 1" })).data.value;',
	"5 sequential": `
		let total = 0;
		for (let i = 0; i < 5; i++) total += (await gizmo.run_luau({ code: "return 1" })).data.value;
		return total;`,
	"5 parallel": `
		const replies = await Promise.all([1, 2, 3, 4, 5].map(() => gizmo.run_luau({ code: "return 1" })));
		return replies.length;`,
	"1 query": 'await gizmo.query({ class: "Part", count: true }); return 1;',
};

const args = process.argv.slice(2);
const dist = args.find((arg) => !arg.startsWith("--"));
const clientOptions = dist ? { dist: resolve(dist) } : {};

function summarize(samples) {
	const sorted = [...samples].sort((a, b) => a - b);
	const at = (share) => Number(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))].toFixed(2));
	return { p50: at(0.5), p95: at(0.95) };
}

async function timed(run) {
	const startedAt = performance.now();
	const result = await run();
	if (result?.isError) throw new Error(result.content[0].text);
	return performance.now() - startedAt;
}

async function measureCases(client, label, results) {
	for (const [name, code] of Object.entries(CASES)) {
		const samples = [];
		for (let round = 0; round < WARMUP + ROUNDS; round++) {
			const elapsed = await timed(() => client.execute({ code }));
			if (round >= WARMUP) samples.push(elapsed);
			await new Promise((resolve) => setTimeout(resolve, THINK_MS));
		}
		results[`${label}: ${name}`] = summarize(samples);
	}
}

const box = await sandbox();
const results = {};
const primary = startClient(box, clientOptions);
try {
	await primary.initialize();
	await primary.request("tools/list");
	const answer = {
		content: [{ type: "text", text: "returned: 1" }],
		structuredContent: { ok: true, value: 1, logs: [] },
	};
	const studio = await connectPlugin(box, { onCall: () => answer });
	await measureCases(primary, "direct", results);

	const proxy = startClient(box, clientOptions);
	await proxy.initialize();
	await measureCases(proxy, "proxy", results);
	await proxy.stop();

	const listed = [];
	const firstCall = [];
	for (let round = 0; round < COLD_STARTS; round++) {
		const startedAt = performance.now();
		const client = startClient(box, clientOptions);
		await client.initialize();
		await client.request("tools/list");
		listed.push(performance.now() - startedAt);
		await client.execute({ code: CASES["1 call"] });
		firstCall.push(performance.now() - startedAt);
		await client.stop();
	}
	results["cold start: tools/list answered"] = summarize(listed);
	results["cold start: first call answered"] = summarize(firstCall);
	await studio.close();
} finally {
	await primary.stop();
	box.remove();
}

if (args.includes("--json")) {
	console.log(JSON.stringify(results));
} else {
	console.log(`${"milliseconds".padEnd(34)}${"p50".padStart(8)}${"p95".padStart(8)}`);
	for (const [name, { p50, p95 }] of Object.entries(results)) {
		console.log(`${name.padEnd(34)}${p50.toFixed(2).padStart(8)}${p95.toFixed(2).padStart(8)}`);
	}
}
