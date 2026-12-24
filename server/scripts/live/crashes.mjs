// Whether an unhandled error arrives with its variables, and whether asking Studio for them can ever hold a DataModel.
//
// To run: add `...crashSolo` to the solo phase in checks.mjs just before its last check, `...crashTwo` likewise to the
// two-client phase, and `crashLeft` to a phase that runs in edit after a playtest. The raw checks take OnStopped from the
// plugin, so they go last.

import { readFileSync } from "node:fs";
import { ms, sleep } from "./studio.mjs";

const SERVER = { context: "server", vm: "plugin" };
const client = (player) => ({ context: "client", player, vm: "plugin" });
const TOKEN = "fixture0123456789abcdefghij";
const LATE_CLIENT_MS = 30_000;
const NAMES = [["the server", SERVER], ["client 1", client(1)], ["client 2", client(2)]];

const fixtureLine = (text) => readFileSync(new URL("fixture/server/Crash.server.luau", import.meta.url), "utf8").split("\n").findIndex((line) => line.includes(text)) + 1;
const firstLine = (err) => err.message.split("\n")[0].slice(0, 200);

async function logs(studio, { context, player }) {
	const reply = await studio.tool("get_logs", { context, player, count: 300, sinceSeconds: 60 });
	return reply.text ?? JSON.stringify(reply.data);
}

/** Fails once in each of `places` and says what get_logs made of it. */
async function failIn(studio, places) {
	const wrong = [];
	const values = [];
	for (const [name, where] of places) {
		await studio.probe("crash", { args: { kind: "nil" }, ...where });
		const text = await logs(studio, where);
		const locals = /^\s*(locals.*)$/m.exec(text)?.[1];
		if (!locals) wrong.push(`${name}: the error came without variables`);
		else if (!/\bhp = 7\b/.test(locals) || !/target = \{.*Name = "Bob"/.test(locals)) wrong.push(`${name}: hp or target is missing`);
		if (text.includes(TOKEN)) wrong.push(`${name}: the whole token is in the log`);
		values.push(`${name} "${locals ?? "nothing"}"`);
	}
	return { ok: wrong.length === 0, value: [...wrong, ...values].join("; ") };
}

const raw = (name, proves, args, judge) => ({
	name,
	seconds: 2,
	proves,
	async run({ studio }) {
		const { events, problem } = await studio.probe("crash_raw", { args, ...SERVER });
		const all = Object.values(events ?? {});
		const { ok, note } = judge(all.filter((event) => event.reason), all);
		return { ok: ok && !problem, value: `${note}${problem ? `, ${problem}` : ""}; ${JSON.stringify(all)}` };
	},
});

const step = (shape) =>
	raw(`crash-step-${shape}`, `a step answered as a ${shape} stops again a line on, which is how a person's breakpoint is handed back`, { kind: "nil", line: fixtureLine('local who = "bob"'), step: shape }, (stops) => ({
		ok: stops[0]?.reason === "Breakpoint" && stops[1]?.reason === "Step",
		note: `stopped for ${stops.map((stop) => stop.reason).join(", then ") || "nothing"}`,
	}));

export const crashSolo = [
	{
		name: "crash-locals",
		seconds: 6,
		proves: "an unhandled error in the server's or the client's scripts is logged with its variables, no token whole, and the test goes on",
		run: ({ studio }) => failIn(studio, NAMES.slice(0, 2)),
	},
	{
		name: "crash-spam",
		seconds: 5,
		proves: "an error every frame costs only its first 20 frames, and what one stop costs",
		async run({ studio }) {
			const { calmMs, firstMs, laterMs } = await studio.probe("crash", { args: { kind: "spam" }, ...SERVER, timeoutSeconds: 30 });
			return { ok: laterMs < calmMs * 1.5, value: `a frame takes ${ms(calmMs)} before, ${ms(firstMs)} while errors stop it and ${ms(laterMs)} after that` };
		},
	},
	raw("crash-raw-error", "Studio's error text ends the line it logs, names the script by a path that resolves, and the break mode can be turned off during a stop", { kind: "nil" }, (stops, all) => {
		const [stop] = stops;
		const logged = all.findIndex((event) => event.logged && stop?.text && event.logged.endsWith(stop.text));
		const path = stop?.frames?.[0]?.path;
		return {
			ok: stops.length === 1 && logged >= 0 && /ServerScriptService\.Fixture\.Crash$/.test(path) && stop.canTurnOff,
			note: `${stops.length} stops, at ${path}, logged ${logged < 0 ? "with another text" : logged > all.indexOf(stop) ? "after it" : "before it"}, read in ${stop?.readMs?.toFixed(2)} ms`,
		};
	}),
	raw("crash-raw-raised", "how a variable reads that nothing uses after error() was called with it", { kind: "raise" }, (stops) => ({
		ok: stops.length === 1,
		note: `hp reads ${JSON.stringify(stops[0]?.frames?.flatMap((frame) => frame.variables ?? []).find?.((text) => / hp:/.test(text)))}`,
	})),
	raw("crash-raw-caught", "an error pcall catches stops nothing", { kind: "caught" }, (stops) => ({ ok: stops.length === 0, note: `${stops.length} stops` })),
	raw("crash-raw-logpoint", "a logpoint never calls OnStopped, so the plugin can't take its own for the person's", { kind: "caught", line: fixtureLine('local who = "bob"'), logpoint: true }, (stops, all) => ({
		ok: stops.length === 0 && all.some((event) => event.logged?.includes("live logpoint")),
		note: `${stops.length} stops`,
	})),
	step("table"),
	step("pair"),
];

export const crashTwo = [
	{
		name: "crash-locals-two",
		seconds: 8,
		proves: "the break mode the test server sets reaches clients in processes of their own, and none of them freezes",
		run: ({ studio }) => failIn(studio, NAMES),
	},
	{
		name: "crash-late-joiner",
		seconds: 25,
		proves: "a client that joins later and fails before its plugin loads doesn't freeze",
		async run({ studio }) {
			await studio.probe("crash_join", SERVER);
			const startedAt = performance.now();
			let said = "";
			while (performance.now() - startedAt < LATE_CLIENT_MS) {
				const answer = await studio.luau("return 7", { context: "client", player: 3 }).catch((err) => (said = firstLine(err)));
				if (answer === 7) return { ok: true, value: `client 3 answered ${ms(performance.now() - startedAt)} after it was added` };
				await sleep(500);
			}
			return { ok: false, value: `client 3 never answered: ${said}; if its window is held, end the test by hand` };
		},
	},
];

export const crashLeft = {
	name: "crash-left",
	seconds: 2,
	proves: "after a playtest errors stop nothing any more, so the person's next test can't freeze",
	async run({ studio }) {
		const { left, control } = await studio.probe("crash_left", { vm: "plugin" });
		if (control === 0) return { skip: "a plugin's error never stops the edit session, so this can't tell; start a test by hand and let it fail" };
		return { ok: left === 0, value: `${left} stops, and ${control} once asked for` };
	},
};
