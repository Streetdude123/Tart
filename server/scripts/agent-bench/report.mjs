// Every number reported, worked out from results.jsonl and nothing else.

import { median } from "../live/studio.mjs";

const NAMES = { this: "Tart", original: "Gizmo", roblox: "Roblox", chrrxs: "Chrrxs" };
const PRODUCTS = Object.keys(NAMES);
const [OURS] = PRODUCTS;
const MEASURES = [
	["input tokens", "inputTotal", 0],
	["  uncached", "input", 0],
	["  cache writes", "cacheWrite", 0],
	["  cache reads", "cacheRead", 0],
	["output tokens", "output", 0],
	["cost, $", "costUsd", 3],
	["cost from cold, $", "coldCostUsd", 3],
	["wall time, s", (run) => run.wallMs / 1000, 1],
	["  in the tool, s", (run) => run.toolMs / 1000, 1],
	["turns", "turns", 0],
	["tool calls", "calls", 0],
	["  tool searches", "searches", 0],
	["failed calls", "toolErrors", 0],
	["pictures", "pictures", 0],
	["reply characters", "replyChars", 0],
	["up-front tokens", "upFront", 0],
];
const COMPARED = MEASURES.filter(([name]) => ["input tokens", "output tokens", "cost, $", "cost from cold, $", "wall time, s"].includes(name));
const RESAMPLES = 4000;

const read = (key) => (typeof key === "function" ? key : (run) => run[key]);
const sum = (values) => values.reduce((total, value) => total + value, 0);
const mean = (values) => sum(values) / values.length;
const groupBy = (runs, key) => Map.groupBy(runs, (run) => run[key]);

/** The same numbers every time, so a report can be made again. */
function* chance(seed) {
	for (;;) {
		seed = (seed * 1664525 + 1013904223) >>> 0;
		yield seed / 2 ** 32;
	}
}

/** One total for each repeat every task was run in, which is what shows how much chance there is in it. */
function totals(runs, key, taskCount) {
	return [...groupBy(runs, "repeat").values()].filter((each) => each.length === taskCount).map((each) => sum(each.map(read(key))));
}

/** How many times as much as ours a product takes of a task, the middle way: every task counts the same. With the range that other tasks like these could have given. */
export function ratio(runs, product, key) {
	const byTask = [...groupBy(runs, "task").values()].flatMap((group) => {
		const [own, theirs] = [OURS, product].map((each) => group.filter((run) => run.product === each).map(read(key)));
		return own.length > 0 && theirs.length > 0 ? [Math.log(median(theirs) / median(own))] : [];
	});
	if (byTask.length === 0) return undefined;
	const random = chance(7);
	const drawn = Array.from({ length: RESAMPLES }, () => mean(byTask.map(() => byTask[Math.floor(random.next().value * byTask.length)]))).sort((a, b) => a - b);
	const [low, high] = [0.025, 0.975].map((share) => Math.exp(drawn[Math.floor(share * RESAMPLES)]));
	return { middle: Math.exp(mean(byTask)), low, high, tasks: byTask.length };
}

export function printReport(records, say) {
	const last = new Map(records.map((record) => [`${record.task} ${record.product} ${record.repeat}`, record]));
	const runs = [...last.values()].filter((record) => record.inputTotal !== undefined && record.verdict !== "infra");
	const infra = records.filter((record) => record.verdict === "infra");
	if (runs.length === 0) return say("no finished runs");
	const of = (product, from = runs) => from.filter((run) => run.product === product);
	const taskIds = [...groupBy(runs, "task").keys()];
	const shown = PRODUCTS.filter((product) => of(product).length > 0);
	const others = shown.filter((product) => product !== OURS);

	say(`\n${"".padEnd(20)}${shown.map((product) => NAMES[product].padStart(28)).join("")}`);
	say(`${"right answers".padEnd(20)}${shown.map((product) => `${of(product).filter((run) => run.verdict === "pass").length} of ${of(product).length}`.padStart(28)).join("")}`);
	say(`per whole round of ${taskIds.length} tasks: median (lowest to highest round)`);
	for (const [name, key, digits] of MEASURES) {
		// Older records don't have all of them.
		if (runs.some((run) => read(key)(run) === undefined)) continue;
		const cells = shown.map((product) => {
			const rounds = totals(of(product), key, taskIds.length);
			if (rounds.length === 0) return "no whole round".padStart(28);
			return `${median(rounds).toFixed(digits)}${rounds.length > 1 ? ` (${Math.min(...rounds).toFixed(digits)} to ${Math.max(...rounds).toFixed(digits)})` : ""}`.padStart(28);
		});
		say(`${name.padEnd(20)}${cells.join("")}`);
	}

	if (shown.includes(OURS) && others.length > 0) {
		for (const [title, some] of [["every task", runs], ...[...groupBy(runs.filter((run) => run.group), "group")].map(([group, own]) => [`the ${group} tasks`, own]), ["running game", runs.filter((run) => run.game)], ["edit only", runs.filter((run) => !run.game)]]) {
			if (some.length === 0) continue;
			say(`\ntimes as much as Tart, ${title}: mean over tasks (95% range over tasks)`);
			for (const [name, key] of COMPARED) {
				if (some.some((run) => read(key)(run) === undefined)) continue;
				const cells = others.map((product) => {
					const each = ratio(some, product, key);
					return (each ? `${each.middle.toFixed(2)} (${each.low.toFixed(2)} to ${each.high.toFixed(2)})` : "").padStart(28);
				});
				say(`${name.trim().padEnd(20)}${"".padStart(28)}${cells.join("")}`);
			}
		}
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
	for (const run of wrong) say(`  ${run.task} ${NAMES[run.product]} ${run.repeat}: ${run.why}`);
	const messy = runs.filter((run) => run.leftPlaytest || run.leftBehind?.length > 0);
	if (messy.length > 0) say("\nleft something behind:");
	for (const run of messy) say(`  ${run.task} ${NAMES[run.product]} ${run.repeat}: ${[run.leftPlaytest && "a running playtest", ...(run.leftBehind ?? []).slice(0, 4)].filter(Boolean).join(", ")}`);
	if (infra.length > 0) say(`\nnot counted, ${infra.length} broken runs:`);
	for (const run of infra) say(`  ${run.task} ${NAMES[run.product] ?? run.product} ${run.repeat}: ${run.why}`);
	say(`\nall runs, broken ones too, cost $${sum(records.map((record) => record.costUsd ?? 0)).toFixed(2)}`);
}
