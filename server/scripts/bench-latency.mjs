// What Tart itself adds to a call: no Studio, no network, a plugin that answers at once.
//
//   node scripts/bench-latency.mjs [dist folder] [--json]

import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { connectPlugin, sandbox, startClient } from "./harness.mjs";

const WARMUP = 20;
const ROUNDS = 150;
const THINK_MS = 5; // an agent never sends its next call the instant a reply lands
const COLD_STARTS = 8;

const CASES = {
	"1 call": 'return (await tart.run_luau({ code: "return 1" })).data.value;',
	"5 sequential": `
		let total = 0;
		for (let i = 0; i < 5; i++) total += (await tart.run_luau({ code: "return 1" })).data.value;
		return total;`,
	"5 parallel": `
		const replies = await Promise.all([1, 2, 3, 4, 5].map(() => tart.run_luau({ code: "return 1" })));
		return replies.length;`,
	"1 query": 'await tart.query({ class: "Part", count: true }); return 1;',
};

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

/** Every build in turn at each step, so that whatever else the computer does slows them alike. */
async function measureCases(clients, label, samples) {
	for (const [name, code] of Object.entries(CASES)) {
		for (let round = 0; round < WARMUP + ROUNDS; round++) {
			for (const [at, client] of clients.entries()) {
				const elapsed = await timed(() => client.execute({ code }));
				if (round >= WARMUP) (samples[at][`${label}: ${name}`] ??= []).push(elapsed);
				await new Promise((resolve) => setTimeout(resolve, THINK_MS));
			}
		}
	}
}

/** For each dist folder, its p50 and p95 by case. */
export async function measure(dists) {
	const samples = dists.map(() => ({}));
	const answer = {
		content: [{ type: "text", text: "returned: 1" }],
		structuredContent: { ok: true, value: 1, logs: [] },
	};
	const builds = [];
	try {
		for (const dist of dists) {
			const box = await sandbox();
			const build = { box, dist, primary: startClient(box, { dist }) };
			builds.push(build);
			await build.primary.initialize();
			await build.primary.request("tools/list");
			build.studio = await connectPlugin(box, { onCall: () => answer });
		}
		await measureCases(builds.map((build) => build.primary), "direct", samples);

		const proxies = builds.map(({ box, dist }) => startClient(box, { dist }));
		for (const proxy of proxies) await proxy.initialize();
		await measureCases(proxies, "proxy", samples);
		for (const proxy of proxies) await proxy.stop();

		for (let round = 0; round < COLD_STARTS; round++) {
			for (const [at, { box, dist }] of builds.entries()) {
				const startedAt = performance.now();
				const client = startClient(box, { dist });
				await client.initialize();
				await client.request("tools/list");
				(samples[at]["cold start: tools/list answered"] ??= []).push(performance.now() - startedAt);
				await client.execute({ code: CASES["1 call"] });
				(samples[at]["cold start: first call answered"] ??= []).push(performance.now() - startedAt);
				await client.stop();
			}
		}
		for (const { studio } of builds) await studio.close();
	} finally {
		for (const { primary, box } of builds) {
			await primary.stop();
			box.remove();
		}
	}
	return samples.map((each) => Object.fromEntries(Object.entries(each).map(([name, values]) => [name, summarize(values)])));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const args = process.argv.slice(2);
	const dist = args.find((arg) => !arg.startsWith("--"));
	const [results] = await measure([dist ? resolve(dist) : undefined]);
	if (args.includes("--json")) {
		console.log(JSON.stringify(results));
	} else {
		console.log(`${"milliseconds".padEnd(34)}${"p50".padStart(8)}${"p95".padStart(8)}`);
		for (const [name, { p50, p95 }] of Object.entries(results)) {
			console.log(`${name.padEnd(34)}${p50.toFixed(2).padStart(8)}${p95.toFixed(2).padStart(8)}`);
		}
	}
}
