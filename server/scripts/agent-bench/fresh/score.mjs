// What each fresh agent spent on Tart: calls, failed calls, and seconds.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
const total = { calls: 0, failed: 0, turns: 0, secs: 0, usd: 0 };
const dir = process.argv[2];
for (const file of readdirSync(dir).filter((f) => f.endsWith(".jsonl")).sort()) {
	const rows = readFileSync(join(dir, file), "utf8").split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
	const asked = new Map(); const bad = []; let calls = 0, end;
	for (const row of rows) {
		for (const b of Array.isArray(row.message?.content) ? row.message.content : []) {
			if (b.type === "tool_use" && b.name.includes("tart")) { calls++; asked.set(b.id, JSON.stringify(b.input)); }
			if (b.type === "tool_result" && asked.has(b.tool_use_id)) {
				const text = typeof b.content === "string" ? b.content : (b.content ?? []).map((c) => c.text ?? "").join("\n");
				if (b.is_error || /FAIL --|hint: |nil value|\bError: /.test(text)) bad.push(text.replace(/\s+/g, " ").slice(0, 170));
			}
		}
		if (row.type === "result") end = row;
	}
	const s = Math.round((end?.duration_ms ?? 0) / 1000);
	console.log(`${file.replace(".jsonl", "").padEnd(10)} ${String(calls).padStart(3)} tart calls, ${bad.length} failed, ${end?.num_turns ?? "?"} turns, ${s}s, $${(end?.total_cost_usd ?? 0).toFixed(2)}`);
	for (const b of bad) console.log("     x", b);
	total.calls += calls; total.failed += bad.length; total.turns += end?.num_turns ?? 0; total.secs += s; total.usd += end?.total_cost_usd ?? 0;
}
console.log("TOTAL", JSON.stringify(total));
