#!/usr/bin/env node
// Asks a real Studio what showing an error's variables (Playtest/Crashes.luau) depends on, one line for each question.
// Needs run.mjs --prepare, its plugin installed and the fixture open. What can leave a DataModel frozen comes last, in a
// client, because the test's server can still end the test then.
//
// Settled in Studio 0.751, and why Tart only reads variables in tests with one player: with more, the mode set on the
// server never reached the clients' processes, and a client that failed as it joined stayed frozen. The mode outlives the
// test, the next one still breaks on errors, and Studio saves it as the person's own choice. No breakpoint can be known of
// before it's hit. After a test ended while a client was held, the next client's debugger refuses every request.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { Bridge } from "./bridge.mjs";
import { FIXTURE_FILE, preparedBuild } from "./build.mjs";
import { Refused, Studio, ms, sleep } from "./studio.mjs";

const SERVER = { context: "server", vm: "plugin" };
const client = (player) => ({ context: "client", player, vm: "plugin" });
const TOKEN = "fixture0123456789abcdefghij";
const AS_BUILT = "as built";
const HELD_AFTER_MS = 1_500;

const source = (path) => readFileSync(new URL(`fixture/${path}`, import.meta.url), "utf8").split(/\r?\n/);
const lineOf = (path, text) => source(path).findIndex((line) => line.includes(text)) + 1;
const serverLine = lineOf("server/Crash.server.luau", 'local price:');
const clientLine = lineOf("first/Crash.client.luau", 'local price:');
const firstLine = (err) => err.message.split("\n")[0].slice(0, 200);
const change = (what) => `CHANGE: ${what}`;

/** What the build under test makes of the person's own choice. */
export async function breakMode(build) {
	const { studioSettings } = await import(pathToFileURL(join(build.dist, "studio-settings.js")).href);
	return studioSettings.breakMode();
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

const isRight = ({ locals, leaks }) => !leaks && /\bitem = "swrod"/.test(locals ?? "") && /price = nil/.test(locals ?? "") && /coins = 120/.test(locals ?? "");

async function errorVariables(studio) {
	const lines = await localsIn(studio, [SERVER, client(1)]);
	return { ok: lines.every(isRight), told: lines.map(({ where, locals }) => `${where}: ${locals ?? "nothing"}`).join("; ") };
}

export const NOT_HERE = "only where Studio is on Windows and set to never break on errors";
const HINT = "variables: true shows its variables";

/** For run.mjs. */
export const variableChecks = [
	{
		name: "error-variables",
		seconds: 14,
		proves: "a test that asks gets an error's variables on either side, without a secret; one that doesn't gets none and is told how; the break setting ends as it was",
		async run({ studio, build }) {
			if ((await breakMode(build)) !== "never") return { skip: NOT_HERE };
			const fail = `game:GetService("RunService"):SetAttribute("LiveCrash", nil) task.wait() game:GetService("RunService"):SetAttribute("LiveCrash", "nil") task.wait(0.2)`;
			const { text: unasked } = await studio.tool("playtest", { action: "run", server: fail });
			await studio.start({ variables: true });
			const { ok, told } = await errorVariables(studio);
			await studio.stop();
			const [wasTold, isPlain, isKept] = [unasked.split(HINT).length === 2, !unasked.includes("locals:"), (await breakMode(build)) === "never"];
			return { ok: ok && wasTold && isPlain && isKept, value: `${told}; unasked: ${isPlain ? "none" : "some"}, ${wasTold ? "told how once" : "not told how once"}; setting ${isKept ? "kept" : "CHANGED"}` };
		},
	},
];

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

/** In the order they are asked. `args` starts a test. */
export const parts = [
	{
		args: { variables: true },
		questions: [
			{
				name: "variables arrive",
				async ask(studio) {
					const { ok, told } = await errorVariables(studio);
					return [told, ok ? AS_BUILT : change("see the raw answers below for why")];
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
					const verdict = exact ? change(`answer with "${exact}", which stops on the very line`) : steps("pair") ? "as built, one line late" : steps("table") ? change("answer with the table") : steps("pause") ? change("answer with a pause") : change("nothing hands a breakpoint back, so never run without knowing there are none");
					return [Object.entries(seen).map(([one, stops]) => `${one}: ${stopLines(stops)}`).join("; "), verdict];
				},
			},
		],
	},
	{
		questions: [
			{
				name: "after a test",
				async ask(studio, build) {
					const { left, control } = await studio.probe("crash_left", { vm: "plugin" });
					const saved = await breakMode(build);
					const verdict = left > 0 || saved !== "never" ? change("the mode isn't put back") : AS_BUILT;
					return [`${left} stops in edit${control === 0 ? " (which never stops, even when asked to)" : ""}, saved setting ${saved}`, verdict];
				},
			},
		],
	},
	{
		args: { variables: true },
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
];

/** Prints one line for each question. Whatever happens, no test is left running and nothing stops on errors. Says whether that worked. */
export async function askAll(studio, say, build, only = parts) {
	let clean = true;
	const end = async () => {
		const ended = await studio.cleanUp();
		// Breakpoints set in a test stay in the place.
		await studio.probe("crash_points", { vm: "plugin" }).catch(() => (ended.clean = false));
		if (!ended.clean) {
			clean = false;
			say(`STOPPED: a test may still run (${ended.detail}). End it by hand, and close any window that is held.`);
		}
	};
	for (const part of only) {
		try {
			let blocked;
			if (part.args) await studio.start(part.args).catch((err) => (blocked = err));
			for (const { name, ask } of part.questions) {
				const [answer, means] = blocked ? [firstLine(blocked), "UNKNOWN: its test didn't start"] : await ask(studio, build).catch((err) => [firstLine(err), "UNKNOWN: ask again"]);
				say(`${name.padEnd(20)}  ${means}  |  ${answer.replaceAll("\n", " ")}`);
			}
		} finally {
			await end();
		}
		if (!clean) break;
	}
	return clean;
}

async function main() {
	const { values: options } = parseArgs({ options: { wait: { type: "string", default: "60" } } });
	const build = preparedBuild("this");
	if (!build) throw new Refused("there's no prepared build of this repo; run run.mjs --prepare first");
	if ((await breakMode(build)) !== "never") throw new Refused("Studio is set to break on errors, or nobody can tell, and this would change it; set it to never first, and back afterwards");
	const bridge = await Bridge.open(build);
	const studio = new Studio({ ...build, port: bridge.port });
	const interrupted = () => void studio.cleanUp().then(() => studio.probe("crash_points", { vm: "plugin" })).finally(() => process.exit(130));
	process.once("SIGINT", interrupted);
	try {
		await studio.connect(Number(options.wait) * 1000, () => console.log(`>>  Open ${FIXTURE_FILE} in Studio, with the plugin from --prepare installed.`));
		if (!(await askAll(studio, console.log, build))) process.exitCode = 1;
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
