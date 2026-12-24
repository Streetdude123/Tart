#!/usr/bin/env node
// Asks a real Studio what showing an error's variables (Playtest/Crashes.luau) depends on, one line for each question.
// Needs run.mjs --prepare, its plugin installed and the fixture open. What can leave a DataModel frozen comes last, in a
// client where that's possible, because the test's server can still end the test then. The very last test is the only one
// whose server could freeze, and then its windows need closing by hand.

import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Bridge } from "./bridge.mjs";
import { FIXTURE_FILE, preparedBuild } from "./build.mjs";
import { Refused, Studio, ms, sleep } from "./studio.mjs";

const SERVER = { context: "server", vm: "plugin" };
const client = (player) => ({ context: "client", player, vm: "plugin" });
const TOKEN = "fixture0123456789abcdefghij";
const AS_BUILT = "as built";
const HELD_AFTER_MS = 1_500;
const LATE_CLIENT_MS = 30_000;
const POINTS_SAVED_MS = 5_000;

const source = (path) => readFileSync(new URL(`fixture/${path}`, import.meta.url), "utf8").split(/\r?\n/);
const lineOf = (path, text) => source(path).findIndex((line) => line.includes(text)) + 1;
const serverLine = lineOf("server/Crash.server.luau", 'local who = "bob"');
const clientLine = lineOf("first/Crash.client.luau", 'local who = "bob"');
const firstLine = (err) => err.message.split("\n")[0].slice(0, 200);
const change = (what) => `CHANGE: ${what}`;

/** The number Studio keeps for what its menu says about breaking on errors: 0 is never. */
export function savedMode() {
	const out = execFileSync("reg", ["query", "HKCU\\Software\\Roblox\\RobloxStudio", "/v", "BreakOnErrorMode"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
	return parseInt(/0x([0-9a-f]+)/i.exec(out)[1], 16);
}

/** The files in which Studio keeps breakpoints, by when they were written. */
function pointFiles() {
	const dir = join(process.env.LOCALAPPDATA, "Roblox", "placeIDEState");
	return new Map(readdirSync(dir).filter((name) => name.endsWith("DebuggerData.xml")).map((name) => [name, statSync(join(dir, name)).mtimeMs]));
}

async function localsIn(studio, places) {
	const lines = [];
	for (const { context, player, ...rest } of places) {
		await studio.probe("crash", { args: { kind: "nil" }, context, player, ...rest });
		const reply = await studio.tool("get_logs", { context, player, count: 300, sinceSeconds: 60 });
		const text = reply.text ?? JSON.stringify(reply.data);
		lines.push({ where: player ? `client ${player}` : context, locals: /^\s*(locals.*)$/m.exec(text)?.[1], leaks: text.includes(TOKEN) });
	}
	return lines;
}

const isRight = ({ locals, leaks }) => !leaks && /\bhp = 7\b/.test(locals ?? "") && /target = \{.*Name = "Bob"/.test(locals ?? "");
const told = (lines) => lines.map(({ where, locals }) => `${where}: ${locals ?? "nothing"}`).join("; ");

async function raw(studio, args) {
	const { events, problem } = await studio.probe("crash_raw", { args, ...SERVER });
	if (problem) throw new Error(problem);
	const all = Object.values(events ?? {});
	return { all, stops: all.filter((event) => event.reason) };
}

const stopLines = (stops) => stops.map(({ reason, frames }) => `${reason} at line ${frames?.[0]?.line ?? "?"}`).join(", then ") || "no stop";

/** Whether this DataModel no longer answers. */
async function isHeld(studio, where) {
	await sleep(HELD_AFTER_MS);
	return studio.luau("return 7", { ...where, timeoutSeconds: 3 }).then(() => false, () => true);
}

async function handStart(studio, noisy) {
	studio.mayBeRunning = true;
	await studio.probe("crash_hand", { args: { start: true, noisy }, vm: "plugin" });
	for (const deadline = Date.now() + 25_000; ; await sleep(300)) {
		const { text } = await studio.tool("playtest", { action: "status" });
		if (/1 client/.test(text ?? "")) return;
		if (Date.now() > deadline) throw new Error("the test started by hand never came up; if it's frozen, that is the answer");
	}
}

/** In the order they are asked. `args` starts a test through Tart, and `hand` one that Tart leaves alone. */
export const parts = [
	{
		questions: [
			{
				name: "breakpoints on disk",
				async ask(studio) {
					const before = pointFiles();
					await studio.probe("crash_points", { args: { set: serverLine }, vm: "plugin" });
					const written = () => [...pointFiles()].filter(([name, at]) => before.get(name) !== at).map(([name]) => name);
					for (const deadline = Date.now() + POINTS_SAVED_MS; written().length === 0 && Date.now() < deadline; ) await sleep(200);
					const files = written();
					return files.length > 0
						? [`a new breakpoint is in ${files.join(", ")} within seconds`, change("read that file before a test and stay off when the person has one that pauses, so none is ever a line late")]
						: [`no file changed within ${ms(POINTS_SAVED_MS)}`, "as built: nobody can know of a breakpoint before it's hit"];
				},
			},
		],
	},
	{
		args: {},
		questions: [
			{
				name: "setting while on",
				async ask() {
					await sleep(1_000);
					const now = savedMode();
					return now === 0
						? ["the person's saved setting stays 0 (never) while the mode is on", AS_BUILT]
						: [`the saved setting became ${now}`, change("a Studio that dies mid-test keeps it, so set it back on the next connect")];
				},
			},
			{
				name: "variables arrive",
				async ask(studio) {
					const lines = await localsIn(studio, [SERVER, client(1)]);
					return [told(lines), lines.every(isRight) ? AS_BUILT : change("see the raw answers below for why")];
				},
			},
			{
				name: "error every frame",
				async ask(studio) {
					const { calmMs, firstMs, laterMs } = await studio.probe("crash", { args: { kind: "spam" }, ...SERVER, timeoutSeconds: 30 });
					const verdict = laterMs >= calmMs * 1.5 ? change("the limit doesn't end it") : firstMs - calmMs > 50 ? change("fewer stops, 20 of them are felt") : AS_BUILT;
					return [`a frame takes ${ms(calmMs)}, ${ms(firstMs)} while errors stop it, ${ms(laterMs)} later`, verdict];
				},
			},
			{
				name: "what a stop says",
				async ask(studio) {
					const { all, stops } = await raw(studio, { kind: "nil" });
					const [stop] = stops;
					if (!stop) return ["an unhandled error didn't stop", change("drop the feature")];
					const path = stop.frames?.[0]?.path;
					const logged = all.findIndex((event) => event.logged?.endsWith(stop.text));
					const wrong = [
						...(/^(game\.)?ServerScriptService\.Fixture\.Crash$/.test(path) ? [] : ["resolve that path"]),
						...(logged < 0 ? ["match the error's text another way"] : []),
						...(stop.canTurnOff ? [] : ["turn the mode off after the stop, not in it"]),
						...(stop.problem ? [stop.problem] : []),
					];
					return [`${path}, logged ${logged < 0 ? "with another text" : logged > all.indexOf(stop) ? "after it" : "before it"}, read in ${stop.readMs.toFixed(2)} ms, ${JSON.stringify(stop.frames)}`, wrong.length ? change(wrong.join("; ")) : AS_BUILT];
				},
			},
			{
				name: "unused variable",
				async ask(studio) {
					const { stops } = await raw(studio, { kind: "raise" });
					const hp = (stops[0]?.frames ?? []).flatMap((frame) => Object.values(frame.variables ?? {})).find((text) => / hp:/.test(text));
					return [`hp = 7, used last in the error's text, reads "${hp ?? "nothing"}"`, `${AS_BUILT}: nil is only shown where it can be the cause`];
				},
			},
			{
				name: "caught by pcall",
				async ask(studio) {
					const { stops } = await raw(studio, { kind: "caught" });
					return [stopLines(stops), stops.length === 0 ? AS_BUILT : change("drop the feature, since games catch errors all the time")];
				},
			},
			{
				name: "logpoint",
				async ask(studio) {
					const { stops } = await raw(studio, { kind: "caught", line: serverLine, logpoint: true });
					return [stopLines(stops), stops.length === 0 ? AS_BUILT : change("stay off while Tart's own logpoints are set")];
				},
			},
			{
				name: "handing back",
				async ask(studio) {
					const seen = {};
					for (const step of ["table", "pair", "pause"]) seen[step] = (await raw(studio, { kind: "caught", line: serverLine, step })).stops;
					const steps = (one) => seen[one][0]?.reason === "Breakpoint" && seen[one][1] !== undefined;
					const exact = Object.keys(seen).find((one) => steps(one) && seen[one][1].frames?.[0]?.line === serverLine);
					const verdict = exact ? change(`answer with "${exact}", which stops on the very line`) : steps("table") ? "as built, one line late" : steps("pair") ? change("answer with the pair") : steps("pause") ? change("answer with a pause") : change("nothing hands a breakpoint back, so never run without knowing there are none");
					return [Object.entries(seen).map(([one, stops]) => `${one}: ${stopLines(stops)}`).join("; "), verdict];
				},
			},
		],
	},
	{
		questions: [
			{
				name: "after a test",
				async ask(studio) {
					const { left, control } = await studio.probe("crash_left", { vm: "plugin" });
					const saved = savedMode();
					const verdict = left > 0 || saved !== 0 ? change("the mode isn't put back") : AS_BUILT;
					return [`${left} stops in edit${control === 0 ? " (which never stops, even when asked to)" : ""}, saved setting ${saved}`, verdict];
				},
			},
		],
	},
	{
		args: { players: 2 },
		questions: [
			{
				name: "clients' processes",
				async ask(studio) {
					await sleep(1_000);
					const lines = await localsIn(studio, [SERVER, client(1), client(2)]);
					return [told(lines), lines.every(isRight) ? AS_BUILT : change("have each DataModel set the mode itself")];
				},
			},
		],
	},
	{
		args: {},
		questions: [
			{
				name: "breakpoint holds",
				async ask(studio) {
					await sleep(1_000);
					await studio.probe("crash_hold", { args: { line: clientLine }, ...client(1) });
					return (await isHeld(studio, client(1))) ? ["a person's breakpoint holds the client, as they expect", AS_BUILT] : ["the client went on past a person's breakpoint", change("never run without knowing there are none")];
				},
			},
		],
	},
	{
		args: {},
		questions: [
			{
				name: "holding by waiting",
				async ask(studio) {
					await sleep(1_000);
					await studio.probe("crash_hold", { args: { line: clientLine, yield: true }, ...client(1) });
					return (await isHeld(studio, client(1)))
						? ["an OnStopped that never answers holds the client on the very line", change("hand breakpoints back that way, if Studio's own Continue button then works: have someone press it")]
						: ["Studio goes on when OnStopped waits", AS_BUILT];
				},
			},
		],
	},
	{
		args: { players: 2 },
		questions: [
			{
				name: "late client",
				async ask(studio) {
					await sleep(1_000);
					await studio.probe("crash_join", SERVER);
					const startedAt = performance.now();
					while (performance.now() - startedAt < LATE_CLIENT_MS) {
						if ((await studio.luau("return 7", { context: "client", player: 3 }).catch(() => undefined)) === 7) return [`client 3 failed as it started and answered after ${ms(performance.now() - startedAt)}`, AS_BUILT];
						await sleep(500);
					}
					return ["client 3 never answered", change("only in tests with one player")];
				},
			},
		],
	},
	{
		hand: true,
		noisy: true,
		// The next part asks whether its mode is still there.
		leavesMode: true,
		questions: [
			{
				name: "mode left on",
				async ask(studio) {
					await studio.probe("crash_listen", { vm: "plugin" });
					const stops = await studio.probe("crash_mode", { args: { mode: "Unhandled" }, ...SERVER });
					// Ended without the plugin's own clean-up, which only acts where it listens.
					await studio.probe("end_test", SERVER).catch(() => {});
					await studio.cleanUp();
					const saved = savedMode();
					return [`stopped ${stops} times in the test; afterwards the saved setting is ${saved}`, saved === 0 ? `${AS_BUILT}: the menu's choice isn't touched` : change("set it back on the next connect, since Studio saved it")];
				},
			},
		],
	},
	{
		hand: true,
		noisy: false,
		questions: [
			{
				name: "mode in next test",
				async ask(studio) {
					const stops = await studio.probe("crash_mode", client(1));
					return [`the next test ${stops > 0 ? "still breaks on errors" : "starts from the person's own setting"}`, stops > 0 ? `${AS_BUILT}: it has to be put back, and only a person whose own choice is never gets it` : change("no need to know the person's choice, since each test starts from it; drop that check")];
				},
			},
		],
	},
];

/** Prints one line for each question. Whatever happens, no test is left running and nothing stops on errors. Says whether that worked. */
export async function askAll(studio, say, only = parts) {
	let clean = true;
	const end = async (leavesMode) => {
		const ended = await studio.cleanUp();
		// Breakpoints set in a test stay in the place.
		if (!leavesMode || !ended.clean) await studio.probe("crash_points", { vm: "plugin" }).catch(() => (ended.clean = false));
		await studio.probe("crash_hand", { args: { noisy: true }, vm: "plugin" }).catch(() => (ended.clean = false));
		if (!ended.clean) {
			clean = false;
			say(`STOPPED: a test may still run (${ended.detail}). End it by hand, and close any window that is held.`);
		}
	};
	for (const part of only) {
		try {
			let blocked;
			if (part.args) await studio.start(part.args).catch((err) => (blocked = err));
			if (part.hand) await handStart(studio, part.noisy).catch((err) => (blocked = err));
			for (const { name, ask } of part.questions) {
				const [answer, means] = blocked ? [firstLine(blocked), "UNKNOWN: its test didn't start"] : await ask(studio).catch((err) => [firstLine(err), "UNKNOWN: ask again"]);
				say(`${name.padEnd(20)}  ${means}  |  ${answer.replaceAll("\n", " ")}`);
			}
		} finally {
			await end(part.leavesMode);
		}
		if (!clean) break;
	}
	return clean;
}

async function main() {
	const { values: options } = parseArgs({ options: { wait: { type: "string", default: "60" } } });
	if (savedMode() !== 0) throw new Refused("Studio is set to break on errors, which this would change; set it to never first, and back afterwards");
	const build = preparedBuild("this");
	if (!build) throw new Refused("there's no prepared build of this repo; run run.mjs --prepare first");
	const bridge = await Bridge.open(build);
	const studio = new Studio({ ...build, port: bridge.port });
	const interrupted = () => void studio.cleanUp().then(() => studio.probe("crash_points", { vm: "plugin" })).finally(() => process.exit(130));
	process.once("SIGINT", interrupted);
	try {
		await studio.connect(Number(options.wait) * 1000, () => console.log(`>>  Open ${FIXTURE_FILE} in Studio, with the plugin from --prepare installed.`));
		if (!(await askAll(studio, console.log))) process.exitCode = 1;
	} finally {
		await studio.close();
		await bridge.close();
	}
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	await main().catch((err) => {
		console.error(err instanceof Refused ? `refused: ${err.message}` : err);
		process.exitCode = 2;
	});
}
