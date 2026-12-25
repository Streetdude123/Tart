// tart.open and close with a real Studio, through a bridge of their own. What that bridge opened is in its own record, by
// which the run puts it away too, however this ends.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { OPENED } from "../../dist/studio/opened.js";
import { PLACES } from "../../dist/studio/place-files.js";
import { isAlive, isTestOf, listProcesses } from "../../dist/studio/processes.js";
import { startClient, textOf } from "../harness.mjs";
import { FIXTURE, OPENS, preparedBuild, projectFor } from "./build.mjs";
import { ms, serverEnv, sleep } from "./studio.mjs";

const NAME = `${FIXTURE}Open`;

/** A project of the check's own, and agents that work in its folder with a bridge to themselves. */
function ownProject() {
	const build = preparedBuild("this", OPENS);
	const folder = join(build.home, "project");
	const recordFile = join(build.home, OPENED);
	mkdirSync(folder, { recursive: true });
	return {
		build,
		folder,
		recordFile,
		record: () => JSON.parse(readFileSync(recordFile, "utf8")),
		write: (version) => writeFileSync(join(folder, "default.project.json"), JSON.stringify(projectFor(NAME, OPENS, version))),
		async agent() {
			// The real plugins folder, as it's asked whether Tart is in it.
			const agent = startClient({ env: { ...serverEnv(build), TART_PLUGINS_DIR: undefined } }, { dist: build.dist, cwd: folder });
			await agent.initialize();
			return agent;
		},
	};
}

/** `tart.open` through one bridge and a test with two players through another, asked for a moment apart. */
export const oneAtATime = {
	name: "one-at-a-time",
	seconds: 90,
	proves: "a window that tart.open opens waits until all of a starting two-player test has connected, and the test's Studios wait until the window has",
	async run({ studio, tap, window }) {
		const { write, record, agent: begin } = ownProject();
		const wrong = [];
		const took = [];
		const agent = await begin();
		const ask = async (code) => textOf(await agent.execute({ code }));
		const open = async () => {
			const at = Date.now();
			const said = await ask('return tart.open(".")');
			if (!said.includes(`tart.place("${NAME}_`)) throw new Error(`open: ${said.slice(0, 300)}`);
			took.push(`open ${ms(Date.now() - at)}`);
			return { doneAt: Date.now(), started: record()[0].started };
		};
		const play = async () => {
			await studio.start({ players: 2 });
			const upAt = Date.now() - (performance.now() - Math.max(...tap.linked.slice(-3).map(({ cameAt }) => cameAt)));
			const processes = (await listProcesses()).filter(({ command }) => isTestOf(command, window.file));
			took.push(`test up ${ms(upAt - Math.min(...processes.map(({ started }) => started)))} after its first process`);
			if (processes.length !== 3) wrong.push(`the test has ${processes.length} processes`);
			return { upAt, started: Math.min(...processes.map(({ started }) => started)) };
		};
		const after = (what, late, early) => {
			took.push(`${what} ${ms(late - early)}`);
			// The clocks of a process's start and of what it told us differ a little.
			if (!(late - early > -100)) wrong.push(`${what} too early`);
		};
		try {
			write("one");
			const first = play();
			await sleep(500);
			const opened = await open();
			after("the window started after the test was up by", opened.started, (await first).upAt);
			await studio.stop();
			await ask("return tart.place((await tart.places())[0]).close()");

			const again = open();
			await sleep(500);
			const test = await play();
			after("the test started after the window was up by", test.started, (await again).doneAt);
			await studio.stop();
			await ask("return tart.place((await tart.places())[0]).close()");
		} finally {
			await agent.stop();
		}
		return { ok: wrong.length === 0, value: [...wrong, ...took].join("; ") };
	},
};

export const openAndClose = {
	name: "open-and-close",
	seconds: 115,
	plugins: ["person"],
	proves: "tart.open builds and opens a Rojo project, opens it or a .rbxl anew when its files changed, and close ends that window and no other: not one of another start, of another place, or that somebody edited",
	async run({ tell }) {
		const { build, folder, recordFile, record, write, agent: start } = ownProject();
		let agent;
		const begin = async () => (agent = await start());
		const wrong = [];
		const took = [];
		const say = async (what, code) => {
			const at = performance.now();
			const text = textOf(await agent.execute({ code }));
			took.push(`${what} ${ms(performance.now() - at)}`);
			tell(`${what}: ${text.replaceAll("\n", " | ").slice(0, 300)}`);
			return text;
		};
		const want = (text, expected, what) => expected.test(text) || wrong.push(`${what}: ${text.slice(0, 300)}`);
		const inIt = (code) => `const [handle] = await tart.places(); const game = tart.place(handle); ${code}`;
		const luau = (code) => inIt(`return (await game.run_luau({ code: ${JSON.stringify(code)} })).data;`);
		const close = (options = "") => inIt(`return game.close(${options});`);
		await begin();
		try {
			write("one");
			want(await say("open", 'const game = await tart.open("."); return [game, Object.keys(game).includes("run_luau"), (await game.run_luau({ code: "return workspace:GetAttribute(\'Version\')" })).data.value];'), new RegExp(`close\\(\\) it when you are done[\\s\\S]*tart\\.place\\("${NAME}_[\\s\\S]*true[\\s\\S]*one`), "the first open");
			const [first] = record();
			want(await say("open again", 'return tart.open(".")'), /open already/, "opening it again");
			want(await say("status", "return tart.status()"), /opened by Tart from .*default\.project\.json/, "status");

			write("two");
			await say("an edit of Tart's own", luau("Instance.new('Folder', workspace).Name = 'ByTart' local s = Instance.new('Script', game.ServerScriptService) s.Name = 'Typed' s.Source = 'print(1)'"));
			want(await say("a playtest", inIt('return game.playtest({ action: "run", server: "return 1" })')), /1/, "a playtest in it");
			want(await say("open the changed files", 'const game = await tart.open("."); return (await game.run_luau({ code: "return workspace:GetAttribute(\'Version\')" })).data.value;'), /files had changed[\s\S]*two/, "opening it with other files");
			if (isAlive(first.id)) wrong.push("the older window is still open");
			const [mine] = record();

			for (const [what, change, expected] of [
				["one of another start", { started: mine.started - 60_000 }, /this is another one/],
				["one of another place", { file: mine.file.replace("Open", "Other") }, /by now, and not/],
				["a number of nobody's window", { id: mine.id + 1 }, /didn't open this window/],
			]) {
				writeFileSync(recordFile, JSON.stringify([{ ...mine, ...change }]));
				want(await say(what, close("{ discard: true }")), expected, what);
			}
			writeFileSync(recordFile, JSON.stringify([mine]));

			// The record outlives the bridge.
			await agent.stop();
			await begin();
			want(await say("status of what the last chat left", "return tart.status()"), /the chat that asked for it is gone/, "a window whose chat is gone");
			await say("until it's back", 'await tart.open("."); return "back"');

			await say("a script to type in", luau("local s = Instance.new('Script', game.ServerScriptService) s.Name = 'Typed' s.Source = 'print(1)'"));
			await say("somebody types", luau("return game.CoreGui.TartLivePerson:Invoke('types')"));
			want(await say("close what was typed in", close()), /text typed in .*Typed/, "after somebody typed");
			want(await say("discard it", close("{ discard: true }")), /^closed /, "discarding");
			if (isAlive(mine.id)) wrong.push("the window is still open");

			await say("open once more", 'await tart.open("."); return "open"');
			const [last] = record();
			await say("somebody drags", luau("Instance.new('Folder', game.ServerStorage).Name = 'LiveUndoSteps' game.CoreGui.TartLivePerson:Invoke('records', 0) task.wait(0.2) return game.CoreGui.TartLivePerson:Invoke('last')"));
			await say("Tart's own work on top", luau("Instance.new('Folder', workspace).Name = 'ByTart'"));
			want(await say("close what was dragged in", close()), /"Person" in its undo history/, "after somebody's own step");
			want(await say("start a test", inIt('return (await game.playtest({ action: "start" })).text')), /playtest|connect/i, "the words of a reply with data");
			want(await say("discard it in a test", close("{ discard: true }")), /^closed /, "discarding in a test");

			await say("open a last time", 'await tart.open("."); return "open"');
			const [untouched] = record();
			await say("an edit of Tart's own", luau("Instance.new('Folder', workspace).Name = 'ByTart'"));
			await say("start a test", inIt('return game.playtest({ action: "start" })'));
			want(await say("close it", close()), /^closed /, "closing a window only Tart used");
			for (const { id } of [last, untouched]) if (isAlive(id)) wrong.push(`process ${id} is still open`);

			const own = `${NAME}Own.rbxl`;
			const rebuild = (version) => {
				write(version);
				execFileSync("rojo", ["build", "-o", own], { cwd: folder, stdio: "ignore" });
			};
			const openOwn = `const game = await tart.open("${own}"); return (await game.run_luau({ code: "return workspace:GetAttribute('Version')" })).data.value;`;
			rebuild("three");
			want(await say("open a .rbxl", openOwn), /three/, "opening a .rbxl");
			rebuild("four");
			want(await say("open the rebuilt .rbxl", openOwn), /the file had changed[\s\S]*four/, "opening it rebuilt");
			want(await say("close the .rbxl", close()), /^closed /, "closing the .rbxl");
			if (!existsSync(join(folder, own))) wrong.push("the .rbxl is gone with its window");

			const places = join(build.home, PLACES);
			const left = existsSync(places) ? readdirSync(places) : [];
			if (left.length > 0) wrong.push(`left in ${basename(places)}: ${left.join(", ")}`);
			if (record().length > 0) wrong.push("the record still names a window");
		} finally {
			await agent.stop();
		}
		return { ok: wrong.length === 0, value: [...wrong, took.join(", ")].join("; ") };
	},
};
