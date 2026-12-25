// The engine features playtest's scripts, touch input and RemoteFunction watching stand on.

import { readFileSync } from "node:fs";
import { SERVER, client, firstLine, ms } from "./studio.mjs";

const CLIENT = client(1);
const HUB = /InvokeHook\.HUB = "(\w+)"/;

/** A check-*.luau with one of its constants set. */
function script(name, constant, value) {
	const source = readFileSync(new URL(`../check-${name}.luau`, import.meta.url), "utf8");
	if (!constant) return source;
	const line = new RegExp(`^local ${constant} = .*$`, "m");
	if (!line.test(source)) throw new Error(`check-${name}.luau has no ${constant}`);
	return source.replace(line, `local ${constant} = ${JSON.stringify(value)}`);
}

const sides = [["server", SERVER], ["client", CLIENT]];
/** `wrong` holds what isn't as it must be. */
const verdict = (wrong, rest) => ({ ok: wrong.length === 0, value: [...wrong, rest].join("; ") });

/** What `job` changed in the edit place's scripts, which must be nothing. */
async function keepingSources(studio, job) {
	const { count } = await studio.probe("sources");
	const result = await job();
	const { changed, tagged } = await studio.probe("sources", { args: { compare: true } });
	// An empty Luau table may arrive as an object.
	const wrong = [...Object.values(changed), ...(tagged ? [`${tagged} scripts still tagged as replaced`] : [])];
	if (count === 0) wrong.push("no script could be read, so nothing was compared");
	return { result, wrong, kept: `${count} scripts of the place byte-identical` };
}

/** Leaves the playtest it started running. */
export async function swapWith(studio, players) {
	studio.mayBeRunning = true;
	const { result, wrong, kept } = await keepingSources(studio, () => studio.luau(script("swap", "PLAYERS", players), { timeoutSeconds: 60 }));
	if (result.problem) wrong.push(result.problem);
	if (result.running !== "new") wrong.push(`the test ran the ${result.running ?? "missing"} Source`);
	if (result.source !== "same") wrong.push("the swapped script didn't get its own Source back");
	if (result.tagged !== 0) wrong.push(`${result.tagged} scripts stayed tagged`);
	const seconds = result.writtenSeconds;
	return verdict(wrong, `the candidate was in the place for ${seconds === undefined ? "an unknown time" : ms(seconds * 1000)}${wrong.length ? "" : `, then ${kept}`}`);
}

export const swapTwo = {
	name: "swap-two",
	seconds: 2,
	proves: "playtest with scripts and 2 players runs the candidate and leaves every script of the place byte-identical",
	run: ({ swapped }) => swapped,
};

export const touch = {
	name: "touch",
	seconds: 4,
	proves: "input:Touch reaches a game as a finger does: a tap presses a button, and a long press, a drag and a pinch are seen",
	async run({ studio }) {
		const { ok, text } = await studio.luau(script("touch"), { timeoutSeconds: 60 });
		const seen = Object.fromEntries([...text.matchAll(/(tapped|long|dragged|pinched|down|up)=([\w.]+)/g)].map(([, name, value]) => [name, value]));
		const wrong = ok ? [] : [firstLine(text)];
		if (seen.tapped !== "1") wrong.push(`the button was pressed ${seen.tapped} times by one tap${seen.tapped === "0" ? ", so buttons need input:Click" : ""}`);
		if (seen.long !== "true") wrong.push("a hold wasn't a long press");
		if (!(Math.abs(seen.dragged - 200) <= 10)) wrong.push(`a 200 px drag came out as ${seen.dragged}`);
		if (!(seen.pinched > 1.5)) wrong.push(`a pinch out to 2.4 times came out as ${seen.pinched}`);
		if (seen.down !== seen.up) wrong.push(`${seen.down} fingers went down and ${seen.up} came up`);
		const problems = text.match(/input: [^\n]*/g) ?? [];
		return verdict([...wrong, ...problems], Object.entries(seen).map((pair) => pair.join(" ")).join(", "));
	},
};

const WATCHED = {
	server: { where: SERVER, wanted: ["Named", "Anonymous", "Plain"], direction: "client to server" },
	client: { where: CLIENT, wanted: ["Ask"], direction: "server to client" },
};
/** What the fixture's handlers answer. Anonymous's result can't be read, and an event has none. */
const ANSWERS = { Named: (asked) => asked * 2, Ask: (asked) => asked + 1000 };
const numberIn = (text) => Number(String(text).match(/-?\d+/)?.[0]);

/** Whether logpoints ran in the test's server, and in its client. */
const isWatched = (studio, hub) =>
	Promise.all(sides.map(([, where]) => studio.probe("logpoint_hub", { args: { hub }, ...where, vm: "game" })));

const hubName = (pluginSource) => readFileSync(`${pluginSource}/Playtest/InvokeHook.luau`, "utf8").match(HUB)[1];

export const toolsEngine = [
	{
		name: "remotes-both-ways",
		seconds: 5,
		proves: "tart.Remotes.Playtest records RemoteFunction calls and their results in both directions, those of a handler without a name and plain events too, without touching a script's text",
		async run({ studio }) {
			studio.mayBeRunning = true;
			const { result, wrong, kept } = await keepingSources(studio, () => studio.luau("return tart.Remotes.Playtest()", { timeoutSeconds: 60 }));
			const values = [];
			for (const [side, { where, wanted, direction }] of Object.entries(WATCHED)) {
				const seen = await studio.probe("invoke_calls", { args: { wanted, answered: wanted.filter((name) => ANSWERS[name]) }, ...where });
				for (const name of wanted) {
					const call = seen[name];
					if (!call || (ANSWERS[name] && !call.results)) {
						wrong.push(`${name} in the ${side}: ${call ? `no result seen (${call.problem})` : "no call seen"}`);
						continue;
					}
					if (call.direction !== direction) wrong.push(`${name} is said to go ${call.direction}`);
					if (!ANSWERS[name]) {
						values.push(`${name} seen`);
						continue;
					}
					const expected = ANSWERS[name](numberIn(call.args));
					if (numberIn(call.results) !== expected) wrong.push(`${name}${call.args} is said to answer ${call.results}`);
					values.push(`${name} ${call.args} -> ${call.results}`);
				}
			}
			return verdict(wrong, `${values.join(", ")}; ${wrong.length ? firstLine(result) : kept}`);
		},
	},
	{
		name: "logpoints-gone",
		seconds: 6,
		proves: "the logpoints of Remotes.Playtest are gone from the next playtest, server and client",
		async run(run) {
			const { studio, pluginSource } = run;
			const hub = hubName(pluginSource);
			studio.mayBeRunning = true;
			// Only a watched test shows that the hub is there to be missed.
			if (!(await isWatched(studio, hub).catch(() => [false])).every(Boolean)) {
				await studio.luau("return tart.Remotes.Playtest()", { timeoutSeconds: 60 });
			}
			const watched = await isWatched(studio, hub);
			await studio.stop();
			// It needs a next test, and swap-one needs one started this way.
			run.swappedOne = await swapWith(studio, 1);
			const later = await isWatched(studio, hub);
			const tell = (found) => sides.map(([side], index) => `${side} ${found[index] ? "yes" : "no"}`).join(", ");
			return { ok: watched.every(Boolean) && !later.some(Boolean), value: `logpoints ran in the watched test: ${tell(watched)}; in the next one: ${tell(later)}` };
		},
	},
	{
		name: "swap-one",
		seconds: ({ wants }) => (wants("logpoints-gone") ? 0 : 5),
		proves: "playtest with scripts and 1 player runs the candidate and leaves every script of the place byte-identical",
		async run({ studio, swappedOne }) {
			if (swappedOne) return swappedOne;
			if (studio.mayBeRunning) await studio.stop();
			return swapWith(studio, 1);
		},
	},
];
