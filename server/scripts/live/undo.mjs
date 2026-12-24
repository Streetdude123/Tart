// What an agent's undo steps (src/plugin/Exec/Steps.luau) take for granted, and whether they hold in a real edit window.
//   node server/scripts/live/undo.mjs [--only undo-facts,undo-step] [--port N --home DIR]

import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { REPO, preparedBuild } from "./build.mjs";
import { Studio, median, ms, sleep } from "./studio.mjs";

const PARTS = 50;
const COST_ROUNDS = 20;
const MOST_EMPTY_MS = 1;
const make = (name, count = 1) => `for _ = 1, ${count} do tart.Make("Part", { Name = "${name}" }, game:GetService("ServerStorage").LiveUndoSteps) end`;

// Every question for ChangeHistoryService: the answer Steps.luau stands on, if it does on one, what that means, and what any other would.
const QUESTIONS = {
	emptyLeavesStep: ["false", "reads leave no step", "reads would fill the person's history: record only once something changed, or drop recording"],
	emptyKeepsRedo: ["true", "a read keeps the person's redo", "every read throws away the person's redo: record only once something changed"],
	stepIsOnTop: ["at once", "the reply can tell an edit from a read", "wait before looking at the top step"],
	undoTakesBack: ["at once", "rollback is done when the reply goes out", "roll back with Cancel instead of Commit and Undo"],
	undoLeavesTop: ["at once", "rollback can check itself", "check the parts, not the top step"],
	secondRecording: ["nil", "taking turns is needed, as built", "each run can have a recording of its own"],
	undoWhileRecording: [undefined, "only informs: tart.Undo() ends the open recording first"],
	appendJoins: ["true", "a run that shared its turn still ends as one step", "drop Append; such a run leaves several steps"],
	emptyAppendKeepsStep: ["true", "a turn without edits leaves the step alone", "drop Append"],
	separatedKeptByUndo: ["true", "an empty recording first keeps earlier edits out of a rollback", "a rollback would take others' edits: ship named steps without it"],
	earlierKeptByUndo: ["false", "the separating recording is needed", "drop the separating recording"],
	othersKeptByUndo: ["false", "code that waited must not be rolled back, as built", "roll back code that waited too"],
	othersKeptByCancel: ["false", "Cancel is no better than Undo", "roll back code that waited too, with Cancel"],
	cancelTakesBack: ["at once", "Cancel would do as a rollback", "Cancel is no use as a rollback"],
	destroyedBackAfterUndo: ["false", "the reply is right that Destroy() isn't rolled back", "drop Destroy() from the rollback reply"],
	clearedBackAfterUndo: ["false", "the same goes for ClearAllChildren", "ClearAllChildren comes back, so only Destroy() needs saying"],
	unparentedBackAfterUndo: ["true", "Parent = nil is the undoable way to remove", "removals never come back: say so in the reply"],
	sourceBackAfterUndo: ["false", "Source isn't tracked: Ctrl+Z can't bring a try_scripts replacement back, and apply_fix leaves no step", "Source is tracked: drop it from the rollback reply; try_scripts relies on its one step"],
	unarchivableTracked: ["true", "a mount_story preview costs one step that does nothing", "make the preview Archivable = false, and it leaves no step"],
	swapUnrecorded: [undefined, "one Undo after replacing and restoring Source with no recording; \"replacement\" is what the whole step prevents"],
};

function explain(name, answer) {
	const [wanted, meaning, otherwise] = QUESTIONS[name] ?? [undefined, "no question by that name"];
	if (wanted === undefined) return { mark: "info", line: `${name}: ${answer} -> ${meaning}` };
	return answer === wanted ? { mark: "as built", line: `${name}: ${answer} -> ${meaning}` } : { mark: "CHANGE", line: `${name}: ${answer}, not ${wanted} -> ${otherwise}` };
}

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
		proves: "ChangeHistoryService does what Steps.luau stands on; every CHANGE line says what to build instead",
		async run({ studio, tell = () => {} }) {
			const answers = await studio.probe("undo_history", { timeoutSeconds: 30 });
			answers.swapUnrecorded = (await studio.probe("undo")).after;
			const { emptyMs, ...rest } = answers;
			const explained = Object.keys(QUESTIONS).map((name) => explain(name, String(rest[name])));
			for (const { mark, line } of explained) tell(`${mark.padEnd(8)}  ${line}`);
			const cheap = emptyMs <= MOST_EMPTY_MS;
			tell(`${cheap ? "as built" : "CHANGE"}  emptyMs: ${emptyMs.toFixed(3)} -> ${cheap ? "a read can afford its two recordings" : "drop the separating recording, and rollback with it"}`);
			const changes = explained.filter(({ mark }) => mark === "CHANGE").map(({ line }) => line);
			if (!cheap) changes.push(`emptyMs: ${emptyMs.toFixed(3)}`);
			return { ok: changes.length === 0, value: changes.join("; ") || `${explained.length + 1} answers fit the design` };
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
	check("undo-late", "what a call leaves running joins its step, and a loop can't bury the person's own steps", async ({ state, run, want }) => {
		await run(`${make("Now")} task.delay(0.2, function() ${make("Late")} end)`);
		await sleep(600);
		const { made, top } = await state();
		want(made.Now === 1 && made.Late === 1, `made ${JSON.stringify(made)}`);
		await state({ undo: true });
		const after = await state();
		want(after.made.Now === undefined && after.made.Late === undefined, `one Undo of "${top}" left ${JSON.stringify(after.made)}`);
	}),
	check("undo-story", "a mount_story preview is one step at most, and neither Undo nor Redo brings it back", async ({ studio, state, run, want }) => {
		await run('tart.Make("ModuleScript", { Name = "Live.story", Source = "return function(target) Instance.new(\\"Frame\\", target) end" }, game:GetService("ServerStorage").LiveUndoSteps)');
		const before = await state();
		await studio.run('await studio.mount_story({ story: "ServerStorage.LiveUndoSteps", screenshot: false }); return true;');
		const { top, story } = await state();
		want(!story, "the preview is still mounted");
		if (top === before.top) return "it left no step";
		want(/mount_story/.test(top), `the top step is "${top}"`);
		for (const direction of ["undo", "redo"]) {
			await state({ [direction]: true });
			want(!(await state()).story, `${direction} brought the preview back`);
		}
		await state({ undo: true });
		return `it left "${top}"`;
	}),
	check("undo-try-scripts", "after try_scripts, neither Undo nor Redo brings a replacement back", async ({ studio, state, run, want }) => {
		const script = "ServerScriptService.Fixture.State";
		const source = () => studio.probe("undo_state", { args: { source: script } });
		const original = await source();
		// Gives what this check set up a step of its own.
		await run("return 1");
		const { top: before } = await state();
		studio.mayBeRunning = true;
		try {
			await studio.run("await studio.try_scripts({ scripts: [{ script: luau.script, source: luau.source }] }); return true;", { script, source: `-- live undo replacement\n${original}` });
			want((await source()) === original, "the original wasn't back while the test ran");
		} finally {
			await studio.cleanUp();
		}
		const { top } = await state();
		if (top !== before) {
			for (const direction of ["undo", "redo"]) {
				await state({ [direction]: true });
				want((await source()) === original, `${direction} brought the replacement back`);
			}
		}
		return top === before ? "it left no step" : `it left "${top}"`;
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
	const { values } = parseArgs({ options: { port: { type: "string" }, home: { type: "string" }, only: { type: "string" } } });
	const only = values.only?.split(",");
	const build = values.port ? { port: Number(values.port), home: values.home, dist: `${REPO}/server/dist` } : preparedBuild("this");
	if (!build) throw new Error("run server/scripts/live/run.mjs --prepare first");
	const studio = new Studio(build);
	try {
		await studio.connect(60_000, () => console.log("waiting for the fixture"));
		for (const { name, proves, run } of undo.filter((each) => !only || only.includes(each.name))) {
			const { ok, value } = await run({ studio, tell: (line) => console.log(`      ${line}`) }).catch((err) => ({ ok: false, value: err.message.split("\n").slice(0, 2).join(" ") }));
			console.log(`${ok ? "pass" : "FAIL"}  ${name.padEnd(16)}  ${value}${ok ? "" : `\n      proves: ${proves}`}`);
			if (!ok) process.exitCode = 1;
		}
		console.log("Not asked, since they need hands: a part dragged, and a Rojo sync, while a call waits.");
	} finally {
		await studio.close();
	}
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
