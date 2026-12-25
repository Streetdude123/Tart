// Whether playtests stay reachable while their connections fail in the ways a run can cause: cut sockets, full slots, a server that goes away.

import { httpAlive, withSink } from "./facts.mjs";
import { IN_PLUGIN_VM, SERVER, client, ms, problem, sleep } from "./studio.mjs";
import { oneStart } from "../../dist/studio/starts.js";

const MB = 1024 * 1024;

/** Which of the test's DataModels have a socket of their own, once those in `wanted` do or it's too late. */
async function ownSockets(tap, wanted) {
	const has = ([role, player]) => tap.own(role, player).length === 1;
	await tap.until(() => wanted.every(has), 2_000);
	const name = ([role, player]) => (player ? `${role} ${player}` : role);
	const without = wanted.filter((one) => !has(one)).map(name);
	return { ok: without.length === 0 && tap.own().length === wanted.length, value: `${tap.own().length} sockets for ${wanted.length} DataModels${without.length ? `, none for ${without.join(", ")}` : ""}` };
}

export const editConnections = [
	{
		name: "refused-stream",
		asksStudio: true,
		seconds: 2,
		proves: "a stream that can't connect doesn't repeat its URL in its Error text, which Tart prints and which can hold a playtest's address",
		async run({ studio }) {
			// Port 1 has no listener on any ordinary machine.
			const { status, text, closed } = await studio.probe("refused_stream", { args: { url: "ws://127.0.0.1:1/playtest/live-secret" }, timeoutSeconds: 15 });
			if (!text) return { ok: false, value: `no Error event came${closed ? ", only Closed" : ""}` };
			const says = `status ${status}, "${text.slice(0, 160)}", then ${closed ? "Closed" : "no Closed event"}`;
			return { ok: !text.includes("live-secret") && closed, value: says };
		},
	},
	{
		name: "big-code",
		seconds: 1,
		proves: "run_luau runs 9 MB of code, more than one script's Source or one frame takes, and Studio's connection survives it",
		async run({ studio, tap }) {
			const before = tap.window();
			const startedAt = performance.now();
			const said = await studio
				.run(`return (await studio.run_luau({ code: "--[[" + "x".repeat(${9 * MB}) + "]] return 7", timeoutSeconds: 30 })).data.value;`)
				.then((value) => (value === 7 ? "ran" : `returned ${value}`), problem);
			const took = performance.now() - startedAt;
			const lost = tap.window() !== before;
			const next = await studio.luau("return 8").catch(problem);
			return { ok: !lost && next === 8 && said === "ran", value: `9 MB: ${said} in ${ms(took)}${lost ? ", and the window's connection dropped" : ""}${next === 8 ? "" : `, and the next call said ${next}`}` };
		},
	},
	{
		name: "big-frame",
		asksStudio: true,
		seconds: 1,
		proves: "Studio reads one 4 MB frame, the most the server puts in one",
		async run({ tap }) {
			const window = tap.window();
			const took = await tap.frame(window, 4 * MB);
			const ok = took !== undefined && window.isOpen;
			const value = `4 MB: ${took === undefined ? "no answer" : `answered in ${ms(took)}`}${window.isOpen ? "" : ", and the connection dropped"}`;
			if (!ok) {
				// Studio may be left holding a connection that reads nothing more, so the checks after this one get a new one.
				window.cut();
				await tap.until(() => tap.window(), 20_000);
			}
			return { ok, value };
		},
	},
];

export const soloConnections = [
	{
		name: "long-code-in-test",
		seconds: 2,
		proves: "code longer than one script's Source takes runs in a playtest too, in the server's and the client's own VM",
		async run({ studio }) {
			const said = [];
			for (const where of [SERVER, client(1)]) {
				const value = await studio.luau(`--[[${"x".repeat(300_000)}]] return 7`, where).catch(problem);
				said.push(`${where.context}: ${value === 7 ? "ran" : value}`);
			}
			return { ok: said.every((each) => each.endsWith(": ran")), value: said.join("; ") };
		},
	},
	{
		name: "own-sockets",
		seconds: 1,
		proves: "a solo test's server and client each open a socket of their own",
		run: ({ tap }) => ownSockets(tap, [["server"], ["client"]]),
	},
	{
		name: "slots-full",
		seconds: 3,
		proves: "a client whose stream slots are all taken still answers, over its link, and gets its own socket back later",
		run: ({ studio, tap }) =>
			withSink(async (http) => {
				const where = { ...client(1), ...IN_PLUGIN_VM };
				const fill = () => studio.probe("fill_slots", { args: { url: http.replace("http", "ws") }, ...where });
				const held = await fill();
				for (const socket of tap.own("client")) socket.cut();
				// The one it lost is free now.
				const { held: all, refused } = await fill();
				if (!refused) return { ok: false, value: `Studio opened ${all} streams and refused none, so its slots never filled` };
				const values = [`${all} streams held (${held.held} before its own was cut)`];
				let ok = false;
				try {
					await tap.cutWindow();
					const answer = await studio.probe("where", client(1)).then(({ client: isClient }) => (isClient ? undefined : "it wasn't the client"), problem);
					const kept = tap.own("client").length;
					ok = !answer && kept === 0;
					values.push(answer ? `the call failed: ${answer}` : "the call was answered", kept ? "but it had a socket, so the slots weren't full" : "over the link");
				} finally {
					await studio.probe("free_slots", where).catch((err) => values.push(`the slots weren't freed: ${problem(err)}`));
				}
				await tap.cutWindow();
				const returned = await tap.until(() => tap.own("client").length === 1, 10_000);
				return { ok: ok && returned === true, value: [...values, returned ? "its own socket is back" : "it never got its own socket back"].join(", ") };
			}),
	},
];

/** How many play in each test. Only a multiplayer test lets the next one start while its server still runs. */
const AGAIN = [2, 1];
const SLOW_END_SECONDS = 4;

/** `ask`'s answer once it's `wanted`, or the last thing it said. */
async function untilSays(tap, wanted, ask) {
	let said;
	await tap.until(async () => (said = await ask().catch(problem)) === wanted, 15_000);
	return said;
}

export const playAgain = {
	name: "play-again",
	seconds: 30,
	proves: "a playtest started while the last one's server is still shutting down has its own server and clients, numbered from 1",
	run: ({ studio, tap }) => oneStart(async () => {
		const from = tap.linked.length;
		const wrong = [];
		studio.mayBeRunning = true;
		await studio.probe("play_again", { args: { players: AGAIN }, ...IN_PLUGIN_VM });
		for (const [index, players] of AGAIN.entries()) {
			const round = index + 1;
			const server = await untilSays(tap, round, () => studio.luau('return game:GetService("StudioTestService"):GetTestArgs().round', { ...SERVER, ...IN_PLUGIN_VM }));
			if (server !== round) return { ok: false, value: `test ${round}'s server never answered: ${server}` };
			await studio.luau(`workspace:SetAttribute("LiveRound", ${round})`, SERVER);
			for (let player = 1; player <= players; player++) {
				const its = await untilSays(tap, round, () => studio.luau('return workspace:GetAttribute("LiveRound")', client(player)));
				if (its !== round) wrong.push(`client ${player} of test ${round} said ${its}`);
			}
			const { text } = await studio.tool("playtest", { action: "status" });
			if (!new RegExp(`\\b${players} clients?\\b(?! \\()`).test(text)) wrong.push(`test ${round} was "${text}"`);
			if (round === AGAIN.length) break;
			await studio.luau(`game:BindToClose(function() task.wait(${SLOW_END_SECONDS}) end)`, SERVER);
			await studio.probe("end_test", { ...SERVER, ...IN_PLUGIN_VM });
		}
		const { clean, detail } = await studio.cleanUp();
		if (!clean) wrong.push(detail);
		const linked = tap.linked.slice(from);
		const servers = linked.filter(({ role }) => role === "server");
		const overlap = servers[0]?.wentAt - servers[1]?.cameAt;
		if (!(overlap > 0)) wrong.push("the first test was gone before the next one came, so this proves nothing");
		return { ok: wrong.length === 0, value: [...wrong, `the first test's server went ${ms(overlap)} after the next one's came`].join("; ") };
	}),
};

export const twoConnections = [
	{
		name: "two-sockets",
		seconds: 1,
		proves: "a multiplayer test's server and both clients each open a socket of their own",
		run: ({ tap }) => ownSockets(tap, [["server"], ["client", 1], ["client", 2]]),
	},
];

// One with only the test's server up is the most common; --all has the server go at every stage of the start.
const OFF_AFTER_MS = [700];
const OFF_AFTER_MS_ALL = [350, 700, 1050, 1400];
const TEST_SECONDS = 2;

export const serverOff = {
	name: "server-off-leaves-nothing",
	seconds: ({ all }) => (all ? 34 : 9),
	proves: "a server that goes away while a playtest starts, and stays away until it's over, costs Studio nothing: HTTP requests still finish",
	async run({ studio, tap, all }) {
		await studio.luau(`workspace:SetAttribute("TartLiveEndsAfter", ${TEST_SECONDS})`);
		const answers = [];
		let back = true;
		try {
			for (const offAfter of all ? OFF_AFTER_MS_ALL : OFF_AFTER_MS) {
				// Nobody is there to hear how it went.
				studio.start().catch(() => {});
				await sleep(offAfter);
				tap.close();
				await sleep((TEST_SECONDS + 5) * 1000);
				await tap.listen();
				back = Boolean(await tap.until(() => tap.window(), 40_000));
				if (back) answers.push(await httpAlive(studio));
				if (!back || answers.at(-1) === "stuck") break;
			}
			const links = await studio.links();
			return { ok: back && links === 0 && answers.every((answer) => answer === "answered"), value: `HTTP after each of ${answers.length} tests: ${answers.join(", ")}; ${links} links${back ? "" : "; the window never came back"}` };
		} finally {
			await studio.luau('workspace:SetAttribute("TartLiveEndsAfter", nil)').catch(() => {});
		}
	},
};

export const leavesNothing = (name) => ({
	name,
	seconds: 1,
	proves: "a playtest that ended leaves no socket and no session behind, and HTTP requests still finish",
	async run({ studio, tap }) {
		if (studio.mayBeRunning) await studio.stop();
		if (tap.everOwn === 0) return { ok: false, value: "no playtest DataModel ever opened a socket, so this proves nothing" };
		await tap.until(() => tap.own().length === 0, 3_000);
		const [left, links, { text }] = [tap.own().length, await studio.links(), await studio.tool("playtest", { action: "status" })];
		const http = await httpAlive(studio);
		return {
			ok: left === 0 && links === 0 && http === "answered" && /^No playtest/.test(text),
			value: `${left} of ${tap.everOwn} playtest sockets open, ${links} links, an HTTP request was ${http}, status "${text}"`,
		};
	},
});
