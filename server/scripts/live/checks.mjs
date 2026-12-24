// What to find out from a real Studio. Each check returns { ok, value } or { skip: why }, and throws when a call failed.

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { clicks } from "./clicks.mjs";
import { killedServer } from "./killed.mjs";
import { editConnections, leavesNothing, serverOff, soloConnections, twoConnections } from "./connections.mjs";
import { swapTwo, swapWith, toolsEngine, touch } from "./engine.mjs";
import { withSink } from "./facts.mjs";
import { input } from "./input.mjs";
import { otherTart, STREAMS } from "./neighbour.mjs";
import { measurePicture } from "./pictures.mjs";
import { IN_PLUGIN_VM, SERVER, client, firstLine, median, ms, sleep } from "./studio.mjs";
import { runErrors } from "./run-errors.mjs";
import { variableChecks } from "./crash-questions.mjs";
import { recovery } from "./recovery.mjs";
import { styles } from "./styles.mjs";
import { undo } from "./undo.mjs";

const BIG_STRING_CHUNKS = 196_608;
const HAND_START_WAIT_MS = 30_000;
const SETTLE_ROUNDS = 8;
// The code starts on the next frame and its lines come within that one, so a second frame would be one too many.
const MOST_CALL_FRAMES = 1.9;
const LATE_BY_AT_MOST_MS = 1_500;
const CANCELLED_WITHIN_SECONDS = 1;
const RAN_OUT = /time.?out|timed out|still running|took longer/i;
const PLAYER = client(1);

const percent = (share) => `${(share * 100).toFixed(1)}%`;

function luauSet(source, name) {
	const body = source.match(new RegExp(`local ${name}[^=]*= \\{([^}]*)\\}`))?.[1];
	if (!body) throw new Error(`src/plugin/Lib/Query.luau has no ${name} list`);
	return [...body.matchAll(/(\w+) = true/g)].map(([, entry]) => entry);
}

const settleSource = readFileSync(new URL("../check-settle.luau", import.meta.url), "utf8");

const settleRounds = (rounds) => Object.entries(rounds).reduce((source, [name, count]) => source.replace(new RegExp(`^local ${name} = \\d+$`, "m"), `local ${name} = ${count}`), settleSource);

/** Has probes/cancel.luau cancel each kind of wait, and says how each ended. */
async function cancelEach(studio, where, args, waits) {
	const problems = [];
	const values = [];
	for (const wait of waits) {
		const ended = await withSink((url) => studio.probe("cancel", { args: { ...args, wait, url }, timeoutSeconds: 40, ...where }));
		if (ended.missing) throw new Error("this plugin build doesn't show its Dispatch; use --prepare's");
		const stopped = /was stopped|couldn't be stopped/.exec(ended.said)?.[0];
		const cleaned = wait === "story" ? !ended.mounted : ended.mark === "cleaned up";
		if (!ended.started || !stopped || !cleaned || ended.seconds > CANCELLED_WITHIN_SECONDS) {
			problems.push(`${wait}: ${ended.started ? "" : "never got to its wait, "}said "${ended.said.slice(0, 160)}" ${ms(ended.seconds * 1000)} after the cancel, ${cleaned ? "cleaned up" : `not cleaned up (${ended.mark ?? "still mounted"})`}`);
		} else values.push(`${wait} ${stopped} in ${ms(ended.seconds * 1000)}`);
	}
	return { ok: problems.length === 0, value: [...problems, ...values].join("; ") };
}

const edit = [
	{
		name: "nested-prints",
		proves: "LogService.MessageOut has fired for every print, even ones inside nested task.defer, by the time run_luau answers",
		async run({ studio }) {
			const quick = settleRounds({ ROUNDS: SETTLE_ROUNDS, WAITING_ROUNDS: SETTLE_ROUNDS, QUIET_ROUNDS: SETTLE_ROUNDS })
				.replace(/^local CONTEXTS = .*$/m, 'local CONTEXTS = { "plugin" }');
			const { failure, lost, lines, settleMs } = (await studio.luau(quick, { timeoutSeconds: 60 })).plugin;
			if (failure) throw new Error(failure);
			return { ok: lost === 0 && lines > 0, value: `${lost} of ${lines} lines lost, waiting for them costs ${settleMs} ms` };
		},
	},
	{
		name: "list-5000",
		proves: "a returned list of 5,000 items crosses the plugin's socket whole",
		async run({ studio }) {
			const { count, sum } = await studio.run(
				`const list = (await studio.run_luau({ code: luau })).data.value;
				return { count: list.length, sum: list.reduce((total, item) => total + item, 0) };`,
				"local list = table.create(5000) for index = 1, 5000 do list[index] = index end return list",
			);
			return { ok: count === 5000 && sum === 12_502_500, value: `${count} items, sum ${sum}` };
		},
	},
	{
		name: "log-bad-byte",
		proves: "a printed byte that isn't UTF-8 reaches the log and doesn't break the message that carries it",
		async run({ studio }) {
			// A line printed by an earlier run too would come back as a reference to that one.
			const mark = `live byte ${Date.now()}`;
			await studio.luau(`print("${mark} [\\255] end")`);
			const reply = await studio.tool("get_logs", { match: mark, count: 5 });
			const line = (reply.text ?? JSON.stringify(reply.data)).split("\n").at(-1);
			return { ok: /live byte \d+ \[.+\] end/.test(line), value: line };
		},
	},
	{
		name: "studio-services",
		proves: "every service that holds something in a known place is either the place's or on Query.luau's list of Studio's own",
		async run({ studio, pluginSource }) {
			const source = readFileSync(join(pluginSource, "Lib", "Query.luau"), "utf8");
			const args = { own: luauSet(source, "STUDIO_OWN"), ours: luauSet(source, "PLACE") };
			const { children, invalid, missing, absent } = await studio.probe("services", { args });
			const problems = [
				...(missing.length ? [`not on the list: ${missing.join(", ")}`] : []),
				...(invalid.length ? [`not a service: ${invalid.join(", ")}`] : []),
			];
			const summary = `${args.own.length} listed, ${absent} of them not created, ${children} services in game`;
			return { ok: problems.length === 0, value: [...problems, summary].join("; ") };
		},
	},
	{
		name: "query-descendants",
		proves: 'QueryDescendants("LuaSourceContainer") matches by inheritance, exactly as an IsA loop does',
		async run({ studio }) {
			const { looped, queried, different, loopMs, queryMs } = await studio.probe("query_descendants");
			return {
				ok: different === 0 && looped > 0,
				value: `${queried} found, ${looped} by loop, ${different} differ; ${queryMs.toFixed(3)} ms against ${loopMs.toFixed(3)} ms`,
			};
		},
	},
	{
		name: "message-context",
		proves: "MessageOut's third argument carries the context table of a structured log",
		async run({ studio }) {
			const { structured, plain } = await studio.probe("message_context");
			const describe = (heard) => (heard ? `${heard.count} arguments, third is ${heard.kind}` : "never heard");
			return {
				ok: structured?.burrito === "carnitas",
				value: `structured: ${describe(structured)}; print: ${describe(plain)}`,
			};
		},
	},
];

edit.push({
	name: "cancel-story",
	proves: "cancelling mount_story while its story waits forever stops the story and takes StarterGui.TartStory away",
	run: ({ studio }) => cancelEach(studio, {}, {}, ["story"]),
});

// Asked elsewhere: they need a playtest.
const probeFacts = [...readFileSync(new URL("./probes/facts.luau", import.meta.url), "utf8").matchAll(/^function facts\.(\w+)/gm)].map(([, name]) => name);
const NEEDS_TEST = ["scriptStart", "gameWritesSource", "clientRequest", "streamClients"];

edit.push({
	name: "facts-edit",
	proves: "the engine behaves as the offline stand-ins assume: event and defer order, prints, task.cancel, JSON, BindableFunctions, HTTP size",
	async run({ studio, facts }) {
		const answers = await withSink((url) => studio.probe("facts", { args: { url }, timeoutSeconds: 30 }));
		for (const name of NEEDS_TEST) delete answers[name];
		return facts.compare(answers, probeFacts.filter((name) => !NEEDS_TEST.includes(name)));
	},
});

/** Starts, checks and stops the solo test again and again. Three checks read the same starts. */
async function starts(run) {
	const { studio } = run;
	const sides = { server: [], client: [] };
	const started = [];
	const stops = [];
	for (let round = 0; round < run.starts; round++) {
		// The first round uses the test the checks before this one ran in.
		started.push(round === 0 && studio.mayBeRunning ? run.startMs : await studio.start());
		sides.server.push(await studio.probe("boot_order", { ...SERVER, ...IN_PLUGIN_VM }));
		sides.client.push(await studio.probe("boot_order", { ...PLAYER, ...IN_PLUGIN_VM }));
		stops.push(await studio.stop());
		if (stops.at(-1).gone === undefined) break;
	}
	return { sides, started, stops };
}

function bootOrder(side) {
	return {
		name: `boot-order-${side}`,
		proves: `Studio starts the game's scripts before the plugin in the test ${side}, on every start, so nothing Tart does there can come first`,
		async run(run) {
			run.cycles ??= starts(run);
			const marks = (await run.cycles).sides[side];
			if (marks.some((mark) => mark.plugin === undefined || mark.plugin === null)) throw new Error("this plugin build doesn't mark when it ran; use --prepare's");
			const gameFirst = marks.filter((mark) => mark.sawPlugin === false).length;
			const lateBy = marks.map((mark) => Math.round((mark.plugin - mark.game) * 1000));
			return { ok: gameFirst === marks.length && marks.length > 0, value: `game first in ${gameFirst} of ${marks.length}; the plugin came ${lateBy.join(" ")} ms later` };
		},
	};
}

const solo = [
	{
		name: "both-answer",
		proves: "the plugin is loaded into the solo test's server and client, as separate DataModels",
		async run({ studio, startMs }) {
			const [server, client] = await Promise.all([
				studio.probe("where", SERVER),
				studio.probe("where", PLAYER),
			]);
			const links = await studio.links();
			return {
				ok: server.server && !server.client && client.client && !client.server && links === 2,
				value: `up in ${ms(startMs)}, ${links} links, server "${server.name}", client "${client.name}" as ${client.player}`,
			};
		},
	},
	{
		name: "module-state",
		proves: "require returns the module the game is running, not a fresh copy, with vm = game and with no vm named",
		async run({ studio }) {
			const logs = await studio.tool("get_logs", { context: "server", match: "%[fixture%] token" });
			const printed = (logs.text ?? "").match(/token ([\w-]+)/)?.[1];
			const read = await studio.probe("live_state", { context: "server", vm: "game" });
			const byDefault = await studio.probe("live_state", SERVER);
			return {
				ok: printed !== undefined && read.token === printed && byDefault.token === printed && read.advanced > 0,
				value: `read ${read.token}, printed ${printed}; without vm it's ${byDefault.token === printed ? "live too" : "a copy"}`,
			};
		},
	},
	{
		name: "game-is-a-stranger",
		proves: "a game script that grabs whatever Tart adds sees the bridge script and gets nothing from it, and the game's VM can't run code in the edit session",
		async run({ studio }) {
			const values = [];
			let ok = true;
			for (const [side, where] of [["server", SERVER], ["client", PLAYER]]) {
				const { seen, got, above, edit, why } = await studio.probe("snoop", { ...where, vm: "game" });
				const gains = [got, above, edit].filter(Boolean);
				ok &&= seen !== "" && gains.length === 0 && /can't call run_luau/.test(why);
				values.push(`${side}: saw ${seen || "nothing, so it never tried"}, got ${gains.join(", ") || "nothing"}`);
			}
			return { ok, value: values.join("; ") };
		},
	},
	{
		name: "game-errors",
		proves: "a print and an error from the game's first frame are both in the test server's log",
		async run({ studio }) {
			const { text = "" } = await studio.tool("get_logs", { context: "server", match: "noisy" });
			const [printed, failed] = [text.includes("noisy printed"), text.includes("noisy failed")];
			return { ok: printed && failed, value: `print ${printed ? "seen" : "lost"}, error ${failed ? "seen" : "lost"}` };
		},
	},
	{
		name: "captured-arguments",
		proves: "a remote hands a buffer, an Instance, a nil hole and a 500-item table back to a client unchanged",
		async run({ studio }) {
			const { ticket, signature } = await studio.probe("odd_offer", { ...SERVER, ...IN_PLUGIN_VM });
			const { count, expected, changed } = await studio.probe("odd_take", { args: { ticket }, ...PLAYER, ...IN_PLUGIN_VM });
			return {
				ok: count === expected && changed.length === 0,
				value: `${count} of ${expected} arguments (${signature.join(", ")}), ${changed.length ? `changed ${changed.join("; ")}` : "none changed"}`,
			};
		},
	},
	{
		name: "big-string",
		proves: "3 MB fits from the test server",
		async run({ studio }) {
			const startedAt = performance.now();
			const { length, same } = await studio.run(
				`const text = (await studio.run_luau({ code: luau, context: "server" })).data.value;
				return { length: text.length, same: text === "0123456789abcdef".repeat(${BIG_STRING_CHUNKS}) };`,
				`return string.rep("0123456789abcdef", ${BIG_STRING_CHUNKS})`,
			);
			return { ok: same, value: `${(length / 1024 / 1024).toFixed(2)} MB ${same ? "intact" : "changed"} in ${ms(performance.now() - startedAt)}` };
		},
	},
	{
		name: "shared-ctx",
		proves: "ctx written in the test server is seen by the client, and the other way round",
		async run({ studio }) {
			const reply = await studio.tool("run_timeline", {
				duration: 1,
				keepOpen: true,
				events: [
					{ at: 0, context: "server", code: "ctx.fromServer = 41 ctx.back = ctx:Await('fromClient', 3)" },
					{ at: 0, context: "client", code: "ctx.fromClient = ctx:Await('fromServer', 3) + 1" },
				],
				assertion: "return ctx.fromServer == 41 and ctx.fromClient == 42 and ctx.back == 42",
			});
			const text = reply.text ?? JSON.stringify(reply.data);
			return { ok: text.startsWith("PASS"), value: firstLine(text) };
		},
	},
	{
		name: "timeout",
		proves: "a call that outlives timeoutSeconds is given up on time, and says so",
		async run({ studio }) {
			const limitMs = 2_000;
			const startedAt = performance.now();
			const problem = await studio.luau("task.wait(20) return 1", { context: "server", timeoutSeconds: limitMs / 1000 }).then(
				(value) => `returned ${value}`,
				(err) => err.message.split("\n").find((line) => RAN_OUT.test(line)) ?? firstLine(err.message),
			);
			const took = performance.now() - startedAt;
			const onTime = took >= limitMs - 100 && took <= limitMs + LATE_BY_AT_MOST_MS;
			return { ok: onTime && RAN_OUT.test(problem), value: `after ${ms(took)}: ${problem.slice(0, 160)}` };
		},
	},
];

const cancelIn = (vm) => ({
	name: `cancel-${vm}-vm`,
	proves: `a cancel ends run_luau in the test server's ${vm} VM during task.wait, RequestAsync and BindableFunction:Invoke, says whether the code stopped, and tart.OnEnd ran`,
	run: ({ studio }) => cancelEach(studio, { ...SERVER, ...IN_PLUGIN_VM }, { vm }, ["wait", "request", "invoke"]),
});

const AGENT_CODE_SECONDS = 4;
const readMark = `return game:GetService("RunService"):GetAttribute("LiveAgent")`;

solo.push(
	{
		name: "settle-in-test",
		proves: "run_luau in a test's server and client returns every line its code printed, and in less than two frames",
		async run({ studio, rounds }) {
			const source = rounds ? settleRounds({ ROUNDS: rounds, WAITING_ROUNDS: Math.ceil(rounds / 5) }) : settleSource;
			const reports = await studio.luau(source, { timeoutSeconds: 60 });
			const values = [];
			let ok = true;
			for (const [side, where] of [["server", SERVER], ["client", PLAYER]]) {
				const { failure, lost, lines, rounds, missing, callMs } = reports[side];
				if (failure) throw new Error(`${side}: ${failure}`);
				const frame = await studio.probe("frame", { ...where, ...IN_PLUGIN_VM });
				ok &&= lost === 0 && lines > 0 && callMs.median <= frame * MOST_CALL_FRAMES;
				values.push(`${side}: ${lost} of ${lines} lines lost in ${rounds} rounds, a call takes ${callMs.median.toFixed(1)} ms at the median, a frame is ${frame.toFixed(1)} ms${lost ? ` (${missing.slice(0, 3).join(", ")})` : ""}`);
			}
			return { ok, value: values.join("; ") };
		},
	},
	cancelIn("plugin"),
	cancelIn("game"),
	{
		name: "cancel-by-agent",
		proves: "when an agent gives up on execute, the code it left running in the test server is stopped and tart.OnEnd runs",
		async run({ studio }) {
			const mark = async (wanted) => {
				const startedAt = performance.now();
				while ((await studio.luau(readMark, { ...SERVER, ...IN_PLUGIN_VM })) !== wanted) {
					if (performance.now() - startedAt > 10_000) return undefined;
					await sleep(50);
				}
				return performance.now() - startedAt;
			};
			const luau = `local marks = game:GetService("RunService") tart.OnEnd(function() marks:SetAttribute("LiveAgent", "cleaned up") end)
				marks:SetAttribute("LiveAgent", "waiting") task.wait(${AGENT_CODE_SECONDS}) marks:SetAttribute("LiveAgent", "went on") task.wait(1)`;
			const code = 'await studio.run_luau({ code: luau, context: "server", timeoutSeconds: 20 });';
			await studio.cancelled(code, luau, () => mark("waiting"));
			const took = await mark("cleaned up");
			if (took === undefined) return { ok: false, value: "not cleaned up 10 s after the cancel" };
			// Cleaned up isn't stopped: only the code going quiet past its wait says that.
			await sleep(AGENT_CODE_SECONDS * 1000 + 500);
			const wentOn = (await studio.luau(readMark, { ...SERVER, ...IN_PLUGIN_VM })) !== "cleaned up";
			return { ok: !wentOn, value: `cleaned up within ${ms(took)} of the cancel${wentOn ? ", but the code went on" : ""}` };
		},
	},
	{
		name: "paused",
		proves: "run_luau still answers in both VMs of a DataModel that RunService:Pause() has paused",
		async run({ studio }) {
			const values = [];
			let ok = true;
			for (const [side, where] of [["server", SERVER], ["client", PLAYER]]) {
				const inPlugin = { ...where, ...IN_PLUGIN_VM };
				try {
					if (await studio.probe("pause", { args: { pause: true }, ...inPlugin })) {
						ok = false;
						values.push(`${side}: Pause() left it running, so nothing was tried`);
						continue;
					}
					for (const vm of ["plugin", "game"]) {
						const startedAt = performance.now();
						const problem = await studio.luau("print('paused') return 1", { ...where, vm, timeoutSeconds: 5 }).then(
							(value) => (value === 1 ? undefined : `returned ${value}`),
							(err) => firstLine(err.message),
						);
						ok &&= problem === undefined;
						values.push(`${side}'s ${vm} VM ${problem === undefined ? `answered in ${ms(performance.now() - startedAt)}` : `didn't: ${problem}`}`);
					}
				} finally {
					// One that stays paused would fail everything after it.
					const goesOn = await studio.probe("pause", { args: { pause: false }, ...inPlugin }).catch(() => false);
					if (!goesOn) {
						ok = false;
						values.push(`${side} stayed paused, so the test was ended`);
						await studio.stop();
					}
				}
				if (!studio.mayBeRunning) break;
			}
			return { ok, value: values.join("; ") };
		},
	},
);

/** Takes one picture as an agent would, saves it, and measures the fixture's marker colours in it. */
async function picture(run, name, args) {
	const { text, images } = await run.studio.raw("return await studio.capture_view(" + JSON.stringify({ ...PLAYER, ...args }) + ");");
	if (images.length !== 1) throw new Error(`${images.length} pictures came back: ${text}`);
	const path = join(run.out, `${name}.jpg`);
	writeFileSync(path, images[0]);
	return { path, ...measurePicture(path) };
}

const NOT_DRAWING = "Studio isn't drawing (is the display off?)";

/** While Studio draws nothing, which only a picture tells, input goes nowhere and no style is worked out. */
function needsDrawing(check, where = { context: "client" }) {
	return {
		...check,
		async run(run) {
			const result = await check.run(run);
			if (result.ok) return result;
			const seen = await run.studio.tool("capture_view", where).catch((err) => err.message);
			return typeof seen === "string" && seen.includes(NOT_DRAWING) ? { skip: NOT_DRAWING } : result;
		},
	};
}

function needsView(check) {
	return {
		...check,
		run: (run) =>
			check.run(run).catch((err) => {
				if (err.message.includes(NOT_DRAWING)) return { skip: NOT_DRAWING };
				if (!/needs the user's OK/.test(err.message)) throw err;
				return { skip: "Studio asks before a plugin may take pictures: pass --allow-capture and accept its prompt" };
			}),
	};
}

const viewState = (run) => run.studio.probe("view_state", { ...PLAYER, ...IN_PLUGIN_VM });
const atRedWall = { cameras: [{ name: "red", pos: [-60, 20, -35], lookAt: [-60, 20, -60], fov: 40 }] };

/** Six cameras that see the board's text at one interface pixel per screen pixel. */
function boardCameras(height, count) {
	const distance = height / (2 * 50 * Math.tan((40 * Math.PI) / 360));
	return Array.from({ length: count }, (_, index) => ({ name: `board ${index + 1}`, pos: [80, 9, 79.5 - distance], lookAt: [80, 9, 80], fov: 40 }));
}

const screenshots = [
	{
		name: "player-view",
		proves: "a capture with nothing asked is exactly the player's view, HUD included",
		async run(run) {
			const shot = await picture(run, "player-view", {});
			const { width, height } = await viewState(run);
			if (shot.hud === undefined) return { skip: `saved ${shot.path}; no PowerShell here to measure it` };
			const expected = (240 * 120) / (width * height);
			const sameShape = Math.abs(shot.width / shot.height - width / height) < 0.02;
			return {
				ok: shot.hud > expected * 0.5 && shot.hud < expected * 2 && sameShape,
				value: `HUD block covers ${percent(shot.hud)}, ${percent(expected)} expected; ${shot.width}x${shot.height} of ${width}x${height}: ${shot.path}`,
			};
		},
	},
	{
		name: "custom-camera",
		proves: "a posed camera is what gets drawn, with the HUD left out and untouched",
		async run(run) {
			const before = await viewState(run);
			const shot = await picture(run, "custom-camera", atRedWall);
			const after = await viewState(run);
			const next = await picture(run, "after-custom-camera", {});
			if (shot.hud === undefined) return { skip: `saved ${shot.path}; no PowerShell here to measure it` };
			return {
				ok: shot.red > 0.6 && shot.hud < 0.001 && next.hud > 0.001 && before.hidden.join() === after.hidden.join(),
				value: `${percent(shot.red)} red wall, ${percent(shot.hud)} HUD, ${percent(next.hud)} HUD in the next player view: ${shot.path}`,
			};
		},
	},
	{
		name: "camera-back",
		proves: "the game's own camera script carries on from where it was after a capture",
		async run(run) {
			const before = await viewState(run);
			await picture(run, "camera-back", atRedWall);
			const after = await viewState(run);
			const moved = Math.max(...before.pose.map((value, index) => Math.abs(value - after.pose[index])));
			return { ok: moved < 0.05 && before.lens === after.lens, value: `moved ${moved.toFixed(4)} studs, ${before.lens} then ${after.lens}` };
		},
	},
	{
		name: "text-sizes",
		proves: "pictures of 10, 14, 18 and 24 px text come back at each scale a sheet uses (a person judges what's readable)",
		async run(run) {
			const { height } = await viewState(run);
			const shots = [
				["text-single", {}],
				["text-hud-at-2x2-scale", { maxSide: 784 }],
				["text-hud-at-3-column-scale", { maxSide: 682 }],
				["text-2x2", { cameras: boardCameras(height, 4) }],
				["text-3-column", { cameras: boardCameras(height, 6) }],
			];
			const saved = [];
			for (const [name, args] of shots) saved.push(`${name} ${(await picture(run, name, args)).width ?? "?"} px wide`);
			return { ok: true, value: `${saved.join(", ")} in ${run.out}` };
		},
	},
].map(needsView);

const editView = needsView({
	name: "edit-view",
	proves: "six cameras of the edit place come back in one sheet, and Studio's camera stays where it was",
	async run(run) {
		const pose = () => run.studio.luau("return tostring(workspace.CurrentCamera.CFrame)");
		const before = await pose();
		const cameras = Array.from({ length: 6 }, (_, index) => ({ ...atRedWall.cameras[0], name: `red ${index + 1}` }));
		const asked = Date.now();
		const shot = await picture(run, "edit-view", { context: "plugin", player: undefined, cameras });
		const took = Date.now() - asked;
		return { ok: shot.red === undefined || (shot.red > 0.6 && before === (await pose())), value: `${percent(shot.red ?? 0)} red wall, ${shot.width}x${shot.height} in ${ms(took)}: ${shot.path}` };
	},
});

const editMode = async (studio) => ((await studio.probe("edit_mode")) ? "active" : "not active");
const howLinksArrived = (arrivals) => (!(arrivals.length >= 2) ? "couldn't ask: nobody saw the links arrive" : arrivals.at(-1) - arrivals[0] > 0.02 ? "one at a time" : "together");

const factsSolo = {
	name: "facts-solo",
	proves: "a solo test behaves as the offline stand-ins assume: links, EditModeActive, when scripts run, and how it ends",
	async run(run) {
		const { studio, facts } = run;
		if (!studio.mayBeRunning) await run.start();
		const marks = [await studio.probe("boot_order", { ...SERVER, ...IN_PLUGIN_VM }), await studio.probe("boot_order", { ...PLAYER, ...IN_PLUGIN_VM })];
		const ask = (only, where) => withSink((url) => studio.probe("facts", { args: { only, url }, timeoutSeconds: 30, ...where }));
		const answers = {
			linkCountSolo: String(await studio.links()),
			linkArrival: howLinksArrived(run.arrivals),
			editModeDuringSolo: await editMode(studio),
			...(await ask(["scriptStart", "streamClients"], { ...SERVER, ...IN_PLUGIN_VM })),
			...(await ask(["clientRequest"], { ...PLAYER, ...IN_PLUGIN_VM })),
			...(await ask(["gameWritesSource"], { context: "server", vm: "game" })),
		};
		const needed = new Set([...NEEDS_TEST, "bootOrder"]);
		// Other plugins' streams come out of the same four, so fewer says nothing about Studio.
		if (Number.parseInt(answers.streamClients, 10) < STREAMS) {
			delete answers.streamClients;
			needed.delete("streamClients");
		}
		if (marks.every((mark) => mark.plugin)) {
			answers.bootOrder = marks.some((mark) => mark.sawPlugin) ? "the plugin can start before the game's scripts" : "the game's scripts start before the plugin";
		}
		const [seconds] = await Promise.all([
			studio.probe("link_loss", { timeoutSeconds: 30 }),
			// The test can be gone before it answers.
			studio.probe("end_test", { ...SERVER, ...IN_PLUGIN_VM }).catch(() => {}),
		]);
		if (seconds >= 0) studio.mayBeRunning = false;
		answers.linkLoss = seconds < 0 ? "never" : seconds < 0.2 ? "at once" : seconds <= 1.5 ? "0.2 to 1.5 s after EndTest" : "later than 1.5 s after EndTest";
		const { ok, value, skip } = facts.compare(answers, needed);
		const gone = `; links gone ${seconds.toFixed(2)} s after EndTest${"streamClients" in answers ? "" : "; stream limit not compared, as other plugins hold some"}`;
		return skip ? { skip: skip + gone } : { ok, value: value + gone };
	},
};

const stopTruth = {
	name: "stop-is-true",
	proves: "when stop reports success no playtest DataModel is linked to the edit window any more",
	async run(run) {
		run.cycles ??= starts(run);
		const { started, stops } = await run.cycles;
		const lied = stops.filter((stop) => stop.leftOver > 0).length;
		const stuck = stops.filter((stop) => stop.gone === undefined).length;
		return {
			ok: lied === 0 && stops.length === run.starts,
			value: `${stops.length} stops, ${lied} with links left${stuck ? `, ${stuck} never ended` : ""}; answered in ${ms(median(stops.map((stop) => stop.answered)))} (longest ${ms(Math.max(...stops.map((stop) => stop.answered)))}), starts took ${ms(median(started))}`,
		};
	},
};

/** The process ids of the open ones, or undefined when this machine can't say. */
export function studioWindows() {
	if (process.platform !== "win32") return undefined;
	const { status, stdout } = spawnSync("tasklist", ["/FI", "IMAGENAME eq RobloxStudioBeta.exe", "/FO", "CSV", "/NH"], { encoding: "utf8", windowsHide: true });
	return status === 0 ? [...stdout.matchAll(/^"RobloxStudioBeta\.exe","(\d+)"/gm)].map(([, id]) => id) : undefined;
}

const FIXTURE_MAIN = "ServerScriptService.Fixture.Main";
const FIXTURE_STATE = "ServerScriptService.Fixture.State";
const fixtureSource = (name) => readFileSync(new URL(`./fixture/server/${name}`, import.meta.url), "utf8");
const PROFILE_SECONDS = 2;

// The tools under test start these playtests themselves.
const byTools = [
	{
		name: "remote-functions",
		proves: "breakpoints that only log, set before a playtest starts, record calls to named and anonymous RemoteFunction handlers",
		async run({ studio }) {
			studio.mayBeRunning = true;
			const said = await studio.luau("return tart.Remotes.Playtest()", { timeoutSeconds: 60 });
			const { named, anonymous, plain } = await studio.probe("remote_calls", SERVER);
			const show = (call) => call ?? "not seen";
			return {
				ok: Boolean(named && anonymous && plain),
				value: `named ${show(named)}; anonymous ${show(anonymous)}; event ${plain ? "seen" : "not seen"}; ${said.split(". ")[0]}`,
			};
		},
	},
	{
		name: "profile-counts",
		proves: "breakpoints that never stop count calls and time lines in a running script, inlined functions included, and the script profiler samples its functions",
		async run({ studio }) {
			const source = fixtureSource("Main.server.luau").split("\n");
			const loopOf = (label, header) => {
				const at = source.findIndex((line) => line.includes(header));
				const last = source.findIndex((line, index) => index > at && line.includes("return sum"));
				return { script: FIXTURE_MAIN, fromLine: at + 2, toLine: last, label };
			};
			studio.mayBeRunning = true;
			const { text } = await studio.tool("profile_scripts", {
				observe: { seconds: PROFILE_SECONDS },
				autoSections: [FIXTURE_MAIN],
				sections: [loopOf("inlined loop", "function work("), loopOf("steady loop", "function Jobs.steady(")],
				dump: false,
			});
			const counts = {
				"work calls": /^ {2}(\d+) .* work:\d+/m,
				"steady calls": /^ {2}(\d+) .* Jobs\.steady:\d+/m,
				"inlined loop runs": /inlined loop: (\d+) runs/,
				"steady loop runs": /steady loop: (\d+) runs/,
			};
			const found = Object.entries(counts).map(([name, pattern]) => [name, Number(text.match(pattern)?.[1] ?? 0)]);
			const sampled = /^ {2}[\d.]+ms \([\d.]+\) .*steady/m.test(text);
			// `work` has no samples of its own once it's inlined, and then the reply has to say so.
			const explained = /^ {2}[\d.]+ms \([\d.]+\) .*work/m.test(text) || / work:\d+ \*$/m.test(text);
			// It runs about every 0.1 s.
			const most = PROFILE_SECONDS * 10 + 2;
			return {
				ok: found.every(([, count]) => count >= most / 2 && count <= most) && sampled && explained,
				value: `${found.map(([name, count]) => `${count} ${name}`).join(", ")} in ${PROFILE_SECONDS} s (${most / 2} to ${most} expected), steady ${sampled ? "sampled" : `not sampled: ${text.match(/functions not sampled[^\n]*/)?.[0] ?? "not in the list"}`}, work's time ${explained ? "explained" : "missing without a word"}`,
			};
		},
	},
	{
		name: "candidate-swap",
		proves: "a playtest copies the Source that was in the edit place as it started, and the edit place has its own back right after",
		async run({ studio }) {
			const readSource = `return game:GetService("ServerScriptService").Fixture.State.Source`;
			const candidate = fixtureSource("State.luau").replace("ticks = 0", "ticks = 1e6");
			studio.mayBeRunning = true;
			await studio.tool("try_scripts", { scripts: [{ script: FIXTURE_STATE, source: candidate }] });
			const back = !(await studio.luau(readSource)).includes("1e6");
			const ticks = await studio.luau(`return (require :: any)(game:GetService("ServerScriptService").Fixture.State).ticks`, { context: "server", vm: "game" });
			await studio.stop();
			return { ok: back && ticks >= 1e6, value: `the test ran ${ticks >= 1e6 ? "the candidate" : "the original"}; the edit place holds ${back ? "the original" : "the candidate"}` };
		},
	},
];

const twoClients = [
	{
		name: "facts-two",
		proves: "a multiplayer test behaves as the offline stand-ins assume: links and EditModeActive",
		async run({ studio, facts }) {
			return facts.compare({ linkCountTwoClients: String(await studio.links()), editModeDuringTwoClients: await editMode(studio) }, []);
		},
	},
	{
		name: "two-attach",
		proves: "every process of a multiplayer test links to the edit window, and its clients are numbered 1 and 2",
		async run({ studio, startMs }) {
			const [links, { text }] = [await studio.links(), await studio.tool("playtest", { action: "status" })];
			return { ok: links === 3 && /2 client/.test(text), value: `up in ${ms(startMs)}, ${links} links, status "${text}"` };
		},
	},
	{
		name: "two-named",
		proves: "a client can be asked for by its player's name, and one nobody has is refused with who is where",
		async run({ studio }) {
			const whoIs = (player) => studio.luau('return game:GetService("Players").LocalPlayer.Name', { context: "client", player });
			const startedAt = performance.now();
			const found = [await whoIs("Player2"), await whoIs("Player1")];
			const took = performance.now() - startedAt;
			const refusal = await whoIs("Nobody").catch((err) => firstLine(err.message));
			return { ok: found.join() === "Player2,Player1" && /client 1 is \w+, client 2 is \w+/.test(refusal), value: `reached ${found.join(" and ")} in ${ms(took)}; ${refusal}` };
		},
	},
	{
		name: "two-reach",
		proves: "run_luau with player 1 and player 2 lands in two different clients of the same server",
		async run({ studio }) {
			const [server, one, two] = await Promise.all([
				studio.probe("where", SERVER),
				studio.probe("where", client(1)),
				studio.probe("where", client(2)),
			]);
			const both = [one.player, two.player];
			return {
				ok: one.player !== two.player && both.every((name) => server.players.includes(name)),
				value: `client 1 is ${one.player}, client 2 is ${two.player}, server has ${server.players.join(" and ")}`,
			};
		},
	},
	needsView({
		name: "two-views",
		proves: "pictures of both clients taken at once each show their own window",
		async run(run) {
			const [one, two] = await Promise.all([picture(run, "client-1", atRedWall), picture(run, "client-2", { player: 2 })]);
			if (one.hud === undefined) return { skip: `saved ${one.path} and ${two.path}; no PowerShell here to measure them` };
			return {
				ok: one.red > 0.6 && one.hud < 0.001 && two.hud > 0.001,
				value: `client 1 posed: ${percent(one.red)} red wall, ${percent(one.hud)} HUD; client 2 as played: ${percent(two.hud)} HUD: ${one.path}, ${two.path}`,
			};
		},
	}),
];

const twoStop = {
	name: "two-stop",
	proves: "ending a multiplayer test closes the server's and both clients' windows",
	async run({ studio, windowsBefore, studioWindows }) {
		// By id, because the person may open or close a window of their own meanwhile.
		const opened = studioWindows()?.filter((id) => !windowsBefore?.includes(id)) ?? [];
		const left = () => (studioWindows() ?? []).filter((id) => opened.includes(id)).length;
		const { answered, leftOver, gone } = await studio.stop();
		const deadline = Date.now() + 10_000;
		while (left() > 0 && Date.now() < deadline) await sleep(250);
		const links = `answered in ${ms(answered)} with ${leftOver} links left${gone === undefined ? " that never went" : ""}`;
		if (leftOver === 0 && opened.length === 0) return { skip: `${links}; no Studio process was seen starting, so nothing says the windows closed` };
		return { ok: leftOver === 0 && left() === 0, value: `${links}; of the ${opened.length} Studio processes it opened, ${left()} still run` };
	},
};

const byHand = [
	{
		name: "hand-started",
		proves: "a test a person starts attaches to its window, and stop ends it",
		async run({ studio, tell }) {
			tell(`Press Play (F5) in the fixture's window now. Waiting ${HAND_START_WAIT_MS / 1000} seconds.`);
			const deadline = Date.now() + HAND_START_WAIT_MS;
			let status = "";
			studio.mayBeRunning = true;
			while (!/^Running/.test(status)) {
				if (Date.now() > deadline) return { skip: "nobody pressed Play" };
				await sleep(500);
				status = (await studio.tool("playtest", { action: "status" })).text;
			}
			while (!/1 client/.test(status) && Date.now() < deadline) {
				await sleep(500);
				status = (await studio.tool("playtest", { action: "status" })).text;
			}
			const { answered, leftOver } = await studio.stop();
			return { ok: leftOver === 0 && /1 client/.test(status), value: `found as "${status}", stopped in ${ms(answered)} with ${leftOver} links left` };
		},
	},
];

/** Has try_scripts start the two-client test, which saves a start of its own. */
async function startBySwap(run) {
	const startedAt = performance.now();
	run.swapped = await swapWith(run.studio, 2).catch((err) => ({ ok: false, value: firstLine(err.message) }));
	const status = async () => (await run.studio.tool("playtest", { action: "status" })).text;
	if (!/^Running/.test(await status())) return run.studio.start({ players: 2 });
	while (!/2 clients/.test(await status()) && performance.now() - startedAt < 90_000) await sleep(200);
	return performance.now() - startedAt;
}

/** Starts the phase's test while watching its links arrive. */
async function startWith(run, players, start = () => run.studio.start(players > 1 ? { players } : {})) {
	run.start = async () => {
		const watching = run.studio.probe("link_arrival", { args: { links: players + 1 }, timeoutSeconds: 60 }).catch(() => []);
		run.startMs = await start();
		run.arrivals = await watching;
	};
	await run.start();
}

export const phases = [
	{ name: "edit", opens: "nothing: runs in the open fixture window", checks: [otherTart, ...edit, editView, ...styles.map((check) => needsDrawing(check, {})), ...editConnections] },
	{
		name: "solo",
		opens: "Play Solo in the fixture window, started and stopped once per --starts",
		prepare: (run) => startWith(run, 1),
		checks: [
			...solo, ...screenshots, needsDrawing(touch), needsDrawing(clicks), needsDrawing(input), ...soloConnections,
			factsSolo, stopTruth, bootOrder("server"), bootOrder("client"), leavesNothing("solo-leaves-nothing"),
		],
	},
	{ name: "tools", opens: "Play Solo a few times more, started by Remotes.Playtest and try_scripts", checks: [...toolsEngine, ...byTools, ...variableChecks] },
	{
		name: "two",
		opens: "one multiplayer test: three extra Studio windows, a server and two clients",
		prepare(run) {
			run.windowsBefore = run.studioWindows();
			return startWith(run, 2, run.wants("swap-two") ? () => startBySwap(run) : undefined);
		},
		checks: [swapTwo, ...twoClients, ...twoConnections, twoStop, leavesNothing("two-leaves-nothing")],
	},
	{ name: "errors", opens: "Play Solo three times, once with a script of the check's own that throws", checks: runErrors },
	{ name: "server-off", opens: "Play Solo four times, each losing the server on the way", checks: [serverOff] },
	{ name: "undo", opens: "nothing, but it makes and undoes steps in the fixture window", onRequest: true, checks: undo },
	{ name: "by-hand", opens: "whatever you start: it asks you to press Play", onRequest: true, checks: byHand },
	{ name: "recovery", opens: "Play Solo once, and it ends the fixture's Studio in the middle and opens it again", onRequest: true, checks: [recovery] },
	{ name: "killed", opens: "Play Solo eight times through the original's server", onRequest: true, byOriginal: true, checks: [killedServer] },
];
