// What an agent's undo steps (src/plugin/Exec/Steps.luau) take for granted, and whether they hold in a real edit window.

import { median, sleep } from "./studio.mjs";

const PARTS = 50;
const COST_CALLS = 200;
const COST_BATCH = 50;
const MANY = 10_000;
const MANY_ROUNDS = 9;
// Of 5 runs of this build the slowest added 21, and a share of the whole swung from -10% to 22% between them.
const MOST_ADDED_MANY_MS = 35;
const MOST_ADDED_MS = 0.5;
const MOST_EMPTY_MS = 1;
const make = (name, count = 1) => `for _ = 1, ${count} do tart.Make("Part", { Name = "${name}" }, game:GetService("ServerStorage").LiveUndoSteps) end`;

// Every question for ChangeHistoryService: the answer Steps.luau stands on, if it does on one, what that means, and what any other would.
const QUESTIONS = {
	emptyLeavesStep: ["false", "reads leave no step", "reads would fill the person's history: record only once something changed, or drop recording"],
	emptyKeepsRedo: ["false", "a read must not record while the person has a redo, as built", "drop the watch in Steps.luau: reads can always record"],
	stepIsOnTop: ["at once", "the reply can tell an edit from a read", "wait before looking at the top step"],
	undoTakesBack: ["at once", "rollback is done when the reply goes out", "roll back with Cancel instead of Commit and Undo"],
	undoLeavesTop: ["at once", "rollback can check itself", "check the parts, not the top step"],
	secondRecording: ["nil", "nobody can record while anyone does, so none is held open, as built", "a recording could stay open while code waits"],
	undoWhileRecording: [undefined, "only informs: no recording is open when tart.Undo() undoes"],
	appendJoins: ["false", "a run that others cut in two leaves two steps, as built", "join them with Append"],
	separatedKeptByUndo: ["true", "an empty recording first keeps earlier edits out of a rollback", "a rollback would take others' edits: ship named steps without it"],
	earlierKeptByUndo: ["false", "the separating recording is needed", "drop the separating recording"],
	othersKeptByUndo: ["false", "code that waited must not be rolled back, as built", "roll back code that waited too"],
	othersKeptByCancel: ["false", "Cancel is no better than Undo", "roll back code that waited too, with Cancel"],
	cancelTakesBack: ["at once", "Cancel would do as a rollback", "Cancel is no use as a rollback"],
	destroyedBackAfterUndo: ["false", "a run that destroyed something keeps its changes, as built", "drop the count of destroyed instances from Steps.luau"],
	clearedBackAfterUndo: ["false", "the same goes for ClearAllChildren", "ClearAllChildren comes back, so only Destroy() needs saying"],
	unparentedBackAfterUndo: ["true", "Parent = nil is the undoable way to remove", "removals never come back: say so in the reply"],
	sourceBackAfterUndo: ["false", "Source isn't tracked: Ctrl+Z can't bring a replacement for playtest's scripts back, and apply_fix leaves no step", "Source is tracked: record the swap and apply_fix, and drop Source from WAYS_TO_UNTRACKED in Steps.luau"],
	editorSourceBackAfterUndo: ["false", "tart.Undo puts back what tart.Edit wrote, as built", "UpdateSourceAsync is tracked: drop Steps.Edited, and record tart.Edit"],
	signals: [undefined, "whether this place hears of a change at once; the other kind only the specs cover"],
	destroyedRefusesParent: ["true", "a destroyed instance is told by its locked Parent, as built", "tell it another way in Steps.luau"],
	removalsHeard: ["true", "each instance of a destroyed tree is heard, and where it was, as built", "count the tree another way in Steps.luau"],
	movesHeardAsRemovals: [undefined, "either is fine: what is still in the place isn't counted"],
	sourceHeard: ["true", "a set Source is heard, as built", "compare the Source of scripts, or refuse to roll back any code that can set it"],
	archivableBackAfterUndo: ["false", "setting Archivable counts as lost, as built", "drop Archivable from WAYS_TO_UNTRACKED in Steps.luau"],
	unarchivableMovedOutComesBack: ["false", "what isn't Archivable stays out, and counts as lost, as built", "drop the untracked count from Steps.luau"],
	unarchivableTracked: ["false", "a mount_story preview stays out of the history, as built", "previews leave a step again: take them out as Steps.Passing does"],
	tagPutBackLeavesStep: ["true", "playtest's scripts has to take its tag out of the history, as built", "Steps.Passing isn't needed"],
	swapUnrecorded: [undefined, "one Undo after replacing and restoring Source; \"replacement\" would be the danger"],
};

function explain(name, answer) {
	const [wanted, meaning, otherwise] = QUESTIONS[name] ?? [undefined, "no question by that name"];
	if (wanted === undefined) return { mark: "info", line: `${name}: ${answer} -> ${meaning}` };
	return answer === wanted ? { mark: "as built", line: `${name}: ${answer} -> ${meaning}` } : { mark: "CHANGE", line: `${name}: ${answer}, not ${wanted} -> ${otherwise}` };
}

/** Runs `job` with an empty folder for its parts, and lists what isn't as it must be. */
function check(name, proves, job, { seconds, plugins } = {}) {
	return {
		name,
		plugins,
		seconds,
		proves,
		async run({ studio, tell }) {
			const state = (args = {}) => studio.probe("undo_state", { args });
			const run = (code, options = {}) => studio.run(
				`const reply = await studio.run_luau({ code: luau, ...${JSON.stringify(options)} }).catch((err) => ({ text: String(err.message ?? err) })); return reply.text ?? JSON.stringify(reply.data ?? null);`, code);
			const wrong = [];
			const want = (holds, problem) => holds || wrong.push(problem);
			await state({ clear: true });
			try {
				const value = await job({ studio, state, run, want, tell });
				want(!(await state()).open, "a recording was left open");
				return { ok: wrong.length === 0, value: [...wrong, value].filter(Boolean).join("; ") };
			} finally {
				await state({ remove: true });
			}
		},
	};
}

export const undo = [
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
	check("undo-whole", "a failed call whose undo would lose something leaves everything, in one short line, and a tart.Undo() of it leaves no lines of Studio's in the reply", async ({ state, run, want }) => {
		const home = 'game:GetService("ServerStorage").LiveUndoSteps';
		await run(make("Old", 41));
		const said = await run(`${home}:ClearAllChildren() ${make("New", 5)} error("on purpose")`);
		const { made } = await state();
		want(made.New === 5 && made.Old === undefined, `left ${JSON.stringify(made)}`);
		want(/still there: it destroyed 41 instances/.test(said) && !/is locked/.test(said), `the reply: ${said}`);
		const undone = await run("return tart.Undo()");
		want(/destroyed 41 instances/.test(undone) && !/output during the run/.test(undone), `tart.Undo() said: ${undone}`);
		want((await state()).made.New === undefined, "tart.Undo() left the new parts");
		await run('tart.Make("ModuleScript", { Name = "Module", Source = "return 1" }, ' + home + ')');
		const source = await run(`${home}.Module.Source = "return 2" error("on purpose")`);
		want(/set the Source of 1 script/.test(source), `after setting Source: ${source}`);
		const scratch = await run(`${make("Scratch")} ${home}.Scratch:Destroy() ${home}.Module.Parent = nil error("on purpose")`);
		const after = await state();
		want(/rolled back/.test(scratch) && after.made.Module === 1 && !after.made.Scratch, `with a scratch part: ${scratch}, ${JSON.stringify(after.made)}`);
	}),
	check("undo-waited", "a call that fails or runs out of time after a wait keeps what it made and names the way back", async ({ state, run, want }) => {
		for (const [code, options] of [[`${make("Failed")} task.wait(0.1) error("on purpose")`, {}], [`${make("Failed")} task.wait(30)`, { timeoutSeconds: 1 }]]) {
			const said = await run(code, options);
			want(/tart\.Undo\(\)/.test(said) && (await state()).made.Failed === 1, `${code}: ${said}`);
			await run("return tart.Undo()");
			want((await state()).made.Failed === undefined, "tart.Undo() didn't take it back");
		}
	}, { seconds: 1.5 }),
	check("undo-overlap", "a call that fails while another is still building takes back only its own parts", async ({ studio, state, want }) => {
		await studio.run(
			`const run = (code) => studio.run_luau({ code }).catch(() => null);
			await Promise.all([run(luau.slow), run(luau.fails)]);
			return true;`,
			{ slow: `${make("Slow")} task.wait(1) ${make("Slow")}`, fails: `task.defer(function() end) ${make("Fails")} error("on purpose")` },
		);
		const { made } = await state();
		want(made.Slow === 2 && made.Fails === undefined, `left ${JSON.stringify(made)}`);
	}, { seconds: 1.2 }),
	check("undo-script", "tart.Edit changes a script for good and answers with the changed lines, open in the editor or not, and tart.Undo() puts it back", async ({ studio, state, run, want }) => {
		const path = "ServerStorage.LiveUndoSteps.Shop";
		const source = () => studio.probe("undo_state", { args: { source: path } });
		await run('tart.Make("ModuleScript", { Name = "Shop", Source = "local a = 1\\nlocal b = 2\\nreturn a" }, game:GetService("ServerStorage").LiveUndoSteps)');
		const original = await source();
		for (const isOpen of [false, true]) {
			const open = isOpen ? `game:GetService("ScriptEditorService"):OpenScriptDocumentAsync(game.${path}) ` : "";
			const said = await run(`${open}${make("Beside")} return tart.Edit("${path}", {{"b = 2", "b = 3"}, {old = "return a", new = "return b"}})`);
			want(said.includes(JSON.stringify(`${path}\n2: local b = 3\n3: return b`)), `the edit said: ${said}`);
			want((await source()) === "local a = 1\nlocal b = 3\nreturn b", `it left ${await source()}`);
			want(/was not found. Nothing was changed/.test(await run(`return tart.Edit("${path}", {{"b = 3", "b = 4"}, {"gone", ""}})`)), "an edit that doesn't fit didn't say so");
			await run("return tart.Undo()");
			want((await source()) === original && !(await state()).made.Beside, `tart.Undo() left ${await source()}`);
		}
		const failed = await run(`tart.Edit("${path}", {{"b = 2", "b = 3"}}) error("on purpose")`);
		want(/tart\.Undo\(\)/.test(failed), `a failed call said: ${failed}`);
		await run("return tart.Undo()");
		want((await source()) === original, `tart.Undo() of the failed call left ${await source()}`);
		await run(`game:GetService("ScriptEditorService"):FindScriptDocument(game.${path}):CloseAsync()`);
	}, { seconds: 1.5 }),
	check("undo-redo", "a read keeps what the person can redo", async ({ state, run, want }) => {
		await run(make("Redone"));
		await state({ undo: true });
		await run("return 1");
		await sleep(200);
		await state({ redo: true });
		want((await state()).made.Redone === 1, "nothing was left to redo");
	}),
	check("undo-late", "what a call leaves running gets one more step once it ends", async ({ state, run, want }) => {
		await run(`${make("Now")} task.delay(0.2, function() ${make("Late")} end)`);
		await sleep(600);
		const { made, top } = await state();
		want(made.Now === 1 && made.Late === 1, `made ${JSON.stringify(made)}`);
		await state({ undo: true });
		await state({ undo: true });
		const after = await state();
		want(after.made.Now === undefined && after.made.Late === undefined, `two Undos from "${top}" left ${JSON.stringify(after.made)}`);
	}),
	check("undo-story", "a mount_story preview never enters the history, and one that is kept can be undone", async ({ studio, state, run, want }) => {
		await run('tart.Make("ModuleScript", { Name = "Live.story", Source = "return function(target) Instance.new(\\"Frame\\", target) end" }, game:GetService("ServerStorage").LiveUndoSteps)');
		const { top: before } = await state();
		const mount = (keep) => studio.run(`return (await studio.mount_story({ story: "ServerStorage.LiveUndoSteps", screenshot: false, keep: ${keep} })).text ?? "";`);
		const said = await mount(false);
		// A cut finds whatever is still waiting for a step.
		await run("return 1");
		const after = await state();
		want(/mounted/.test(said) && !after.story && after.top === before, `the preview said "${said}" and left ${JSON.stringify(after)}`);
		await mount(true);
		const kept = await state();
		want(kept.story && /mount_story/.test(kept.top), `keeping it left ${JSON.stringify(kept)}`);
		await state({ undo: true });
		want(!(await state()).story, "Undo left the kept preview");
	}),
];

/** What the steps stand on and what they cost, asked again when Studio changes. */
export const undoEngine = [
	{
		name: "undo-facts",
		proves: "ChangeHistoryService does what Steps.luau stands on; every CHANGE line says what to build instead",
		async run({ studio, tell }) {
			const { emptyMs, ...answers } = await studio.probe("undo_history", { timeoutSeconds: 30 });
			answers.swapUnrecorded = (await studio.probe("undo")).after;
			const explained = Object.keys(QUESTIONS).map((name) => explain(name, String(answers[name])));
			for (const { mark, line } of explained) tell(`${mark.padEnd(8)}  ${line}`);
			const cheap = emptyMs <= MOST_EMPTY_MS;
			tell(`${cheap ? "as built" : "CHANGE"}  emptyMs: ${emptyMs.toFixed(3)} -> ${cheap ? "a read can afford its two recordings" : "drop the separating recording, and rollback with it"}`);
			const changes = explained.filter(({ mark }) => mark === "CHANGE").map(({ line }) => line);
			if (!cheap) changes.push(`emptyMs: ${emptyMs.toFixed(3)}`);
			return { ok: changes.length === 0, value: changes.join("; ") || `${explained.length + 1} answers fit the design` };
		},
	},
	{
		name: "undo-kinds",
		proves: "an undo takes back attributes, tags, services, terrain and model scale; what it names is lost, and Steps.luau has to tell it",
		async run({ studio }) {
			const kept = await studio.probe("undo_kinds", { timeoutSeconds: 30 });
			return { ok: kept === "none", value: `not taken back: ${kept}` };
		},
	},
	check("undo-swap", "a playtest with changed scripts leaves nothing in the history, and the original in the script", async ({ studio, state, run, want }) => {
		const script = "ServerScriptService.Fixture.State";
		const source = () => studio.probe("undo_state", { args: { source: script } });
		const original = await source();
		await run(make("Before"));
		const { top: before } = await state();
		studio.mayBeRunning = true;
		try {
			await studio.run("await studio.playtest({ action: 'start', scripts: [{ script: luau.script, source: luau.source }] }); return true;", { script, source: `-- live undo replacement\n${original}` });
			want((await source()) === original, "the original wasn't back while the test ran");
		} finally {
			await studio.cleanUp();
		}
		await run("return 1");
		const { top } = await state();
		want(top === before, `it left "${top}"`);
		await state({ undo: true });
		want((await source()) === original, "an Undo after it changed the script");
	}, { seconds: 5 }),
	check("undo-person", "what a second plugin does while a call waits stays out of tart's way: its recording is allowed, and its edit has a step to undo", async ({ state, run, want, tell }) => {
		if (!(await run('return game:GetService("CoreGui"):FindFirstChild("TartLivePerson") ~= nil')).includes("true")) return "TartLive-person.rbxmx isn't installed, so nothing was asked";
		const hands = (how, seconds) => `game:GetService("CoreGui").TartLivePerson:Invoke("${how}", ${seconds})`;
		for (const how of ["records", "doesn't"]) {
			await state({ clear: true });
			await run("return 1");
			const { top: before } = await state();
			await run(`${make("First")} ${hands(how, 0.2)} task.wait(0.5) ${make("Second")}`);
			const person = await run(`return ${hands("last", 0)}`);
			const trail = [];
			for (let step = 0; step < 5; step++) {
				const { top, made } = await state();
				trail.push(`"${top}" ${JSON.stringify(made)}`);
				if (top === before) break;
				await state({ undo: true });
			}
			tell(`${how === "records" ? "recording" : "not recording"}, it got ${person}; undoing: ${trail.join(" -> ")}`);
			if (how === "records") want(/recorded\W+true/.test(person), "the second plugin couldn't record while a call waited");
		}
	}, { plugins: ["person"] }),
	{
		name: "undo-cost",
		seconds: 18,
		proves: `a step adds under ${MOST_ADDED_MS} ms to a call that reads and to one that edits, and under ${MOST_ADDED_MANY_MS} ms to one that makes, moves or removes ${MANY} parts`,
		async run({ studio, tell }) {
			const times = {};
			await studio.probe("undo_state", { args: { clear: true } });
			try {
				for (let batch = 0; batch < COST_CALLS / COST_BATCH; batch++) {
					// Every other batch starts with the other kind, so a drift in Studio's speed falls on both.
					for (const recorded of batch % 2 ? [true, false] : [false, true]) {
						await studio.probe("undo_recording", { args: { on: recorded } });
						for (const [kind, code] of [["read", "return 1"], ["edit", make("Cost")]]) {
							for (let call = 0; call < COST_BATCH; call++) {
								const startedAt = performance.now();
								await studio.luau(code);
								(times[`${kind} ${recorded}`] ??= []).push(performance.now() - startedAt);
							}
						}
					}
				}
				const inside = await studio.probe("undo_recording", { args: { on: true, rounds: COST_CALLS } });
				const wrong = [];
				for (const [job, { on, off }] of Object.entries(await studio.probe("undo_recording", { args: { on: true, many: MANY, rounds: MANY_ROUNDS }, timeoutSeconds: 60 }))) {
					const slower = (on / off - 1) * 100;
					tell(`${job} ${MANY} parts: ${on.toFixed(1)} ms with steps, ${off.toFixed(1)} without (${slower.toFixed(1)}%)`);
					if (on - off > MOST_ADDED_MANY_MS && !job.includes("Source")) wrong.push(`${job} ${MANY} parts takes ${(on - off).toFixed(1)} ms longer`);
				}
				for (const kind of ["read", "edit"]) {
					const [on, off] = [times[`${kind} true`], times[`${kind} false`]].map(median);
					tell(`${kind}: p50 ${on.toFixed(2)} ms with steps, ${off.toFixed(2)} without, ${times[`${kind} true`].length} calls each; inside Studio ${inside[kind].on.toFixed(3)} and ${inside[kind].off.toFixed(3)}`);
					if (on - off > MOST_ADDED_MS) wrong.push(`a ${kind} takes ${(on - off).toFixed(2)} ms longer`);
				}
				return { ok: wrong.length === 0, value: wrong.join("; ") };
			} finally {
				await studio.probe("undo_recording", { args: { on: true } });
				await studio.probe("undo_state", { args: { remove: true } });
			}
		},
	},
];
