// What an agent's undo steps (src/plugin/Exec/Steps.luau) take for granted, and whether they hold in a real edit window.
//   node server/scripts/live/undo.mjs [--port N --home DIR]

import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { REPO, preparedBuild } from "./build.mjs";
import { Studio, median, ms } from "./studio.mjs";

const PARTS = 50;
const COST_ROUNDS = 20;
const MOST_EMPTY_MS = 1;
const make = (name, count = 1) => `for _ = 1, ${count} do tart.Make("Part", { Name = "${name}" }, game:GetService("ServerStorage").LiveUndoSteps) end`;

// What Steps.luau stands on. The rest of the answers are only reported.
const WANTED = {
	emptyLeavesStep: "false",
	stepIsOnTop: "at once",
	undoTakesBack: "at once",
	undoLeavesTop: "at once",
	secondRecording: "nil",
	separatedKeptByUndo: "true",
	appendJoins: "true",
	emptyAppendKeepsStep: "true",
};

/** Runs `job` with an empty folder for its parts, and lists what isn't as it must be. */
function check(name, proves, job) {
	return {
		name,
		proves,
		async run({ studio }) {
			const state = (args = {}) => studio.probe("undo_state", { args });
			const run = (code, options = {}) => studio.run(
				`const reply = await studio.run_luau({ code: luau, ...${JSON.stringify(options)} }).catch((err) => ({ text: String(err.message ?? err) })); return reply.text ?? JSON.stringify(reply.data ?? null);`, code);
			const wrong = [];
			const want = (holds, problem) => holds || wrong.push(problem);
			await state({ clear: true });
			try {
				const value = await job({ studio, state, run, want });
				want(!(await state()).open, "a recording was left open");
				return { ok: wrong.length === 0, value: [...wrong, value].filter(Boolean).join("; ") };
			} finally {
				await state({ remove: true });
			}
		},
	};
}

export const undo = [
	{
		name: "undo-facts",
		proves: "ChangeHistoryService does what Steps.luau stands on; the rest says whether Cancel would do better and what the replies may promise",
		async run({ studio }) {
			const answers = await studio.probe("undo_history", { timeoutSeconds: 30 });
			const wrong = Object.entries(WANTED).filter(([name, want]) => answers[name] !== want).map(([name, want]) => `${name} should be ${want}`);
			if (answers.emptyMs > MOST_EMPTY_MS) wrong.push(`an empty recording should cost under ${MOST_EMPTY_MS} ms`);
			const said = Object.entries(answers).sort(([a], [b]) => a.localeCompare(b)).map(([name, answer]) => `${name}: ${typeof answer === "number" ? answer.toFixed(3) : answer}`);
			return { ok: wrong.length === 0, value: [...wrong, said.join(", ")].join("; ") };
		},
	},
	check("undo-step", `a call that makes ${PARTS} parts is one named step, and tart.Undo() removes them all`, async ({ state, run, want }) => {
		await run(`-- Build ${PARTS} parts\n${make("Built", PARTS)}`);
		const built = await state();
		want(built.made.Built === PARTS && / Build 50 parts$/.test(built.top), `after the build: ${JSON.stringify(built)}`);
		await run("return tart.Undo()");
		const undone = await state();
		want(undone.made.Built === undefined && undone.top !== built.top, `after tart.Undo(): ${JSON.stringify(undone)}`);
		return `the step was "${built.top}"`;
	}),
	check("undo-read", "calls that only read or print leave the person's undo history as it was", async ({ state, run, want }) => {
		await run(make("Before"));
		const { top } = await state();
		for (const read of ["return #tart.Find()", 'print("live undo read")', "task.wait(0.1) return 1"]) {
			await run(read);
			const after = await state();
			want(after.top === top, `${read} left "${after.top}"`);
		}
	}),
	check("undo-rollback", "a call that fails without waiting takes back what it made, and nothing anyone else made before it", async ({ state, run, want }) => {
		await state({ add: "Others" });
		const said = await run(`${make("Half", 3)} error("on purpose")`);
		const { made } = await state();
		want(made.Half === undefined && made.Others === 1, `left ${JSON.stringify(made)}`);
		want(/rolled back/.test(said), `the reply didn't say so: ${said}`);
		want(!/rolled back/.test(await run('error("a read, on purpose")')), "a failed read said it was rolled back");
	}),
	check("undo-waited", "a call that fails or runs out of time after a wait keeps what it made and names the way back", async ({ state, run, want }) => {
		for (const [code, options] of [[`${make("Failed")} task.wait(0.1) error("on purpose")`, {}], [`${make("Failed")} task.wait(30)`, { timeoutSeconds: 1 }]]) {
			const said = await run(code, options);
			want(/tart\.Undo\(\)/.test(said) && (await state()).made.Failed === 1, `${code}: ${said}`);
			await run("return tart.Undo()");
			want((await state()).made.Failed === undefined, "tart.Undo() didn't take it back");
		}
	}),
	check("undo-overlap", "a call that fails while another is still building takes back only its own parts", async ({ studio, state, want }) => {
		await studio.run(
			`const run = (code) => studio.run_luau({ code }).catch(() => null);
			await Promise.all([run(luau.slow), run(luau.fails)]);
			return true;`,
			{ slow: `${make("Slow")} task.wait(1) ${make("Slow")}`, fails: `task.defer(function() end) ${make("Fails")} error("on purpose")` },
		);
		const { made } = await state();
		want(made.Slow === 2 && made.Fails === undefined, `left ${JSON.stringify(made)}`);
	}),
	check("undo-cost", "what recording adds to a call that only reads", async ({ studio }) => {
		const times = await studio.run(
			`const times = { recorded: [], plain: [] };
			for (let round = 0; round < ${COST_ROUNDS}; round++) for (const [kind, code] of Object.entries(luau)) {
				const startedAt = Date.now();
				await studio.run_luau({ code });
				times[kind].push(Date.now() - startedAt);
			}
			return times;`,
			{ recorded: "return 1", plain: "return 1 -- ChangeHistoryService" },
		);
		return `${ms(median(times.recorded))} recorded, ${ms(median(times.plain))} not`;
	}),
];

async function main() {
	const { values } = parseArgs({ options: { port: { type: "string" }, home: { type: "string" } } });
	const build = values.port ? { port: Number(values.port), home: values.home, dist: `${REPO}/server/dist` } : preparedBuild("this");
	if (!build) throw new Error("run server/scripts/live/run.mjs --prepare first");
	const studio = new Studio(build);
	try {
		await studio.connect(60_000, () => console.log("waiting for the fixture"));
		for (const { name, proves, run } of undo) {
			const { ok, value } = await run({ studio }).catch((err) => ({ ok: false, value: err.message.split("\n").slice(0, 2).join(" ") }));
			console.log(`${ok ? "pass" : "FAIL"}  ${name.padEnd(14)}  ${value}${ok ? "" : `\n      proves: ${proves}`}`);
			if (!ok) process.exitCode = 1;
		}
	} finally {
		await studio.close();
	}
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
