// Every number reported, worked out from results.jsonl and nothing else.

import { median } from "../live/studio.mjs";

const PRODUCTS = ["original", "this"];
const MEASURES = [
	["input tokens", "inputTotal", 0],
	["  uncached", "input", 0],
	["  cache writes", "cacheWrite", 0],
	["  cache reads", "cacheRead", 0],
	["output tokens", "output", 0],
	["cost, $", "costUsd", 3],
	["wall time, s", (run) => run.wallMs / 1000, 1],
	["  in the tool, s", (run) => run.toolMs / 1000, 1],
	["turns", "turns", 0],
	["tool calls", "calls", 0],
	["failed calls", "toolErrors", 0],
	["reply characters", "replyChars", 0],
	["up-front tokens", "upFront", 0],
];

const read = (key) => (typeof key === "function" ? key : (run) => run[key]);
const sum = (values) => values.reduce((total, value) => total + value, 0);
const change = (from, to) => (from ? `${to >= from ? "+" : ""}${Math.round((to / from - 1) * 100)}%` : "");
const groupBy = (runs, key) => Map.groupBy(runs, (run) => run[key]);

/** One total for each repeat every task was run in, which is what shows how much chance there is in it. */
function totals(runs, key, taskCount) {
	return [...groupBy(runs, "repeat").values()].filter((each) => each.length === taskCount).map((each) => sum(each.map(read(key))));
}

export function printReport(records, say) {
	const last = new Map(records.map((record) => [`${record.task} ${record.product} ${record.repeat}`, record]));
	const runs = [...last.values()].filter((record) => record.inputTotal !== undefined && record.verdict !== "infra");
	const infra = records.filter((record) => record.verdict === "infra");
	if (runs.length === 0) return say("no finished runs");
	const of = (product, from = runs) => from.filter((run) => run.product === product);
	const taskIds = [...groupBy(runs, "task").keys()];
	const shown = PRODUCTS.filter((product) => of(product).length > 0);

	say(`\n${"".padEnd(20)}${shown.map((product) => product.padStart(28)).join("")}${"change".padStart(9)}`);
	say(`${"right answers".padEnd(20)}${shown.map((product) => `${of(product).filter((run) => run.verdict === "pass").length} of ${of(product).length}`.padStart(28)).join("")}`);
	say(`per whole round of ${taskIds.length} tasks: median (lowest to highest round)`);
	for (const [name, key, digits] of MEASURES) {
		const rounds = shown.map((product) => totals(of(product), key, taskIds.length));
		if (rounds.some((each) => each.length === 0)) continue;
		const cells = rounds.map((each) => `${median(each).toFixed(digits)} (${Math.min(...each).toFixed(digits)} to ${Math.max(...each).toFixed(digits)})`.padStart(28));
		say(`${name.padEnd(20)}${cells.join("")}${(shown.length === 2 ? change(median(rounds[0]), median(rounds[1])) : "").padStart(9)}`);
	}

	for (const [title, key] of [["by task", "task"], ["by need of a running game", "game"]]) {
		say(`\n${title}: right, then medians of input tokens, output tokens, seconds, calls`);
		for (const [value, group] of groupBy(runs, key)) {
			const cells = shown.map((product) => {
				const own = of(product, group);
				if (own.length === 0) return "".padStart(38);
				const mid = (name) => median(own.map(read(name)));
				return `${own.filter((run) => run.verdict === "pass").length}/${own.length}  ${(mid("inputTotal") / 1000).toFixed(1)}k  ${Math.round(mid("output"))}  ${(mid("wallMs") / 1000).toFixed(1)} s  ${mid("calls")}`.padStart(38);
			});
			say(`${String(key === "game" ? (value ? "running game" : "edit only") : value).padEnd(20)}${cells.join("")}`);
		}
	}

	const wrong = runs.filter((run) => run.verdict === "fail");
	if (wrong.length > 0) say("\nwrong:");
	for (const run of wrong) say(`  ${run.task} ${run.product} ${run.repeat}: ${run.why}`);
	const messy = runs.filter((run) => run.leftPlaytest || run.leftBehind?.length > 0);
	if (messy.length > 0) say("\nleft something behind:");
	for (const run of messy) say(`  ${run.task} ${run.product} ${run.repeat}: ${[run.leftPlaytest && "a running playtest", ...(run.leftBehind ?? []).slice(0, 4)].filter(Boolean).join(", ")}`);
	if (infra.length > 0) say(`\nnot counted, ${infra.length} broken runs:`);
	for (const run of infra) say(`  ${run.task} ${run.product} ${run.repeat}: ${run.why}`);
}
