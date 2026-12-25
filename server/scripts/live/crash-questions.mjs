// Whether a test that asks gets an error's variables (Playtest/Crashes.luau).
//
// Settled in Studio 0.751, and why Tart only reads variables in tests with one player: with more, the mode set on the
// server never reached the clients' processes, and a client that failed as it joined stayed frozen. The mode outlives the
// test, the next one still breaks on errors, and Studio saves it as the person's own choice. No breakpoint can be known of
// before it's hit. After a test ended while a client was held, the next client's debugger refuses every request.

import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { IN_PLUGIN_VM, SERVER as GAME_SERVER, client as gameClient, sleep } from "./studio.mjs";

const SERVER = { ...GAME_SERVER, ...IN_PLUGIN_VM };
const client = (player) => ({ ...gameClient(player), ...IN_PLUGIN_VM });
const TOKEN = "fixture0123456789abcdefghij";

/** What the build under test makes of the person's own choice. */
export async function breakMode(build) {
	const { studioSettings } = await import(pathToFileURL(join(build.dist, "studio-settings.js")).href);
	return studioSettings.breakMode();
}

async function localsIn(studio, places) {
	const lines = [];
	for (const { context, player, ...rest } of places) {
		await studio.probe("crash", { context, player, ...rest });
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
		seconds: 10,
		proves: "a test that asks gets an error's variables on either side, without a secret; one that doesn't gets none and is told how; the break setting ends as it was",
		async run({ studio, build }) {
			if ((await breakMode(build)) !== "never") return { skip: NOT_HERE };
			if (studio.mayBeRunning) await studio.stop();
			const fail = `game:GetService("RunService"):SetAttribute("LiveCrash", nil) task.wait() game:GetService("RunService"):SetAttribute("LiveCrash", true) task.wait(0.2)`;
			const { text: unasked } = await studio.tool("playtest", { action: "run", format: "text", server: fail });
			await studio.start({ variables: true });
			// The mode reached the test's server up to 0.1 s later in Studio 0.751, and nothing there says when.
			await sleep(250);
			const { ok, told } = await errorVariables(studio);
			await studio.stop();
			const [wasTold, isPlain, isKept] = [unasked.split(HINT).length === 2, !unasked.includes("locals:"), (await breakMode(build)) === "never"];
			return { ok: ok && wasTold && isPlain && isKept, value: `${told}; unasked: ${isPlain ? "none" : "some"}, ${wasTold ? "told how once" : "not told how once"}; setting ${isKept ? "kept" : "CHANGED"}` };
		},
	},
];
