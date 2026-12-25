// Whether a started playtest answers once its game can be played, and what is said when it can't.

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SERVER, client, firstLine, ms, sleep, withScripts } from "./studio.mjs";

const NAME = "TartLiveBuilds";
const PARTS = 3_000;
/** Batches for about 2.5 s, with pauses of up to 0.3 s in between, then the interface on the client once the world is whole. */
const BUILDS = {
	server: `for index = 1, 60 do
	for row = 1, 50 do local part = Instance.new("Part") part.Name = "${NAME}Part" part.Anchored = true part.Position = Vector3.new(index * 5, 200, row * 5) part.Parent = workspace end
	task.wait()
	if index % 10 == 0 then task.wait(0.3) end
end
workspace:SetAttribute("${NAME}", true)`,
	client: `while not workspace:GetAttribute("${NAME}") do task.wait() end
local gui = Instance.new("ScreenGui") gui.Name = "${NAME}Gui"
for index = 1, 40 do Instance.new("Frame", gui) end
gui.Parent = game:GetService("Players").LocalPlayer.PlayerGui`,
};
const COUNT = `local parts = #workspace:QueryDescendants("#${NAME}Part") local player = game:GetService("Players").LocalPlayer
return { parts = parts, gui = player ~= nil and player.PlayerGui:FindFirstChild("${NAME}Gui") ~= nil, character = player ~= nil and player.Character ~= nil }`;

const said = ({ problem, ready }) => (problem ? firstLine(problem) : JSON.stringify(ready ?? "not waited for"));

/** Starts one and gives its data, or the message of the error it was. */
async function start(studio, args = {}) {
	studio.mayBeRunning = true;
	const startedAt = performance.now();
	const { ready, problem } = await studio.tool("playtest", { action: "start", ...args }).then(({ data }) => data, (err) => ({ problem: err.message }));
	return { ready, problem, took: performance.now() - startedAt };
}

/** The project's own files, for as long as `job` takes. */
async function withFiles(studio, files, job) {
	const folder = join(studio.folder, ".tart");
	mkdirSync(folder, { recursive: true });
	for (const [side, source] of Object.entries(files)) writeFileSync(join(folder, `ready.${side}.luau`), source);
	try {
		return await job();
	} finally {
		rmSync(folder, { recursive: true, force: true });
		if (studio.mayBeRunning) await studio.stop();
	}
}

export const readyChecks = [
	{
		name: "ready-by-itself",
		seconds: 25,
		proves: "a start answers once the game has built its world and interface, which nobody told it about, a game with nothing to build costs little, and ready: false doesn't wait",
		run: async ({ studio }) => {
			const empty = await start(studio);
			await studio.stop();
			return withScripts(studio, NAME, BUILDS, async () => {
				const built = await start(studio);
				const there = await studio.luau(COUNT, client(1));
				await studio.stop();
				const skipped = await start(studio, { ready: false });
				const early = await studio.luau(COUNT, SERVER);
				const ok = empty.ready?.seconds < 2.5 && built.ready?.seconds > 1 && there.parts === PARTS && there.gui && there.character && !skipped.problem && !skipped.ready && early.parts < PARTS;
				return {
					ok,
					value: `an empty game: ${said(empty)} ${ms(empty.took)} in all; one that builds: ${said(built)} ${ms(built.took)}, with ${there.parts} of ${PARTS} parts${there.gui ? " and its interface" : ""}; without waiting: ${ms(skipped.took)}, with ${early.parts}`,
				};
			});
		},
	},
	{
		name: "ready-by-file",
		seconds: 20,
		proves: "the project's own files decide for their side, and one that fails is an error that names the file and line and leaves the playtest open",
		run: async ({ studio }) => {
			const waits = `local at = workspace:GetAttribute("${NAME}At") or os.clock()\nworkspace:SetAttribute("${NAME}At", at)\nreturn os.clock() - at > 2, "the doors are shut"`;
			const good = await withFiles(studio, { server: waits }, () => start(studio));
			const { problem, status } = await withFiles(studio, { client: "\nerror('no such door')" }, async () => ({
				...(await start(studio)),
				status: (await studio.tool("playtest", { action: "status" })).text,
			}));
			const ok = good.ready?.seconds >= 2 && good.ready.by?.join() === ".tart/ready.server.luau" && /client 1 isn't ready .*\.tart\/ready\.client\.luau:2: no such door/.test(problem) && /^Running/.test(status);
			return { ok, value: `${said(good)} | ${firstLine(problem)} | ${status}` };
		},
	},
	{
		name: "ready-cancelled",
		seconds: 8,
		proves: "a start cancelled while the game gets ready ends the check and the playtest",
		run: async ({ studio }) =>
			withFiles(studio, { server: "return false" }, async () => {
				studio.mayBeRunning = true;
				const starting = studio.client.execute({ code: `return await ${studio.global}.playtest({ action: "start" });` });
				starting.catch(() => {});
				while ((await studio.links()) < 2) await sleep(200);
				await sleep(3_000);
				starting.cancel();
				const cancelledAt = performance.now();
				const gone = await studio.untilGone(cancelledAt);
				studio.mayBeRunning = gone === undefined;
				return { ok: gone !== undefined, value: gone === undefined ? "the playtest is still there" : `gone ${ms(gone)} after the cancel` };
			}),
	},
	{
		name: "edited-candidate",
		seconds: 6,
		proves: "playtest runs a script with edits made to it, and leaves the original in the place; start takes a running test's place and says so, as it was, and a run leaves it alone",
		run: ({ studio }) =>
			withScripts(studio, NAME, { server: `workspace:SetAttribute("${NAME}Price", 10)` }, async () => {
				const script = `ServerScriptService.${NAME}`;
				const play = (action, price, more) => studio.tool("playtest", { action, scripts: [{ script, edits: [{ old: "10", new: `${price}` }] }], ...more }).then(({ data }) => data, (err) => ({ problem: firstLine(err.message) }));
				const PRICE = `return workspace:GetAttribute("${NAME}Price")`;
				studio.mayBeRunning = true;
				const ran = [];
				for (const price of [15, 20]) ran.push((await play("run", price, { server: PRICE, format: "json" })).server?.value);
				const { problem: wrong } = await studio.tool("playtest", { action: "start", scripts: [{ script, edits: [{ old: "11", new: "25" }] }] }).then(() => ({}), (err) => ({ problem: firstLine(err.message) }));
				const first = await play("start", 25, { lag: 200 });
				const { problem: beside } = await play("run", 30, { server: PRICE });
				const kept = await studio.luau(PRICE, SERVER);
				const second = await play("start", 35);
				const now = await studio.luau(PRICE, SERVER);
				const lag = await studio.luau("return settings():GetService('NetworkSettings').InboundNetworkMinDelayMs");
				const source = await studio.luau(`return game:GetService("ServerScriptService").${NAME}.Source`);
				const ok = ran.join() === "15,20" && wrong?.includes('edits[0]: old "11" was not found') && !first.restarted && /already running/.test(beside) && kept === 25 && second.restarted === true && now === 35 && lag === 100 && source.includes("10");
				return { ok, value: `runs with ${ran.join(" and ")}; started with ${kept}, a run beside it: ${beside}; restarted (${second.restarted}) with ${now}, lag each way ${lag}; the place holds ${source}; a wrong edit: ${wrong}` };
			}),
	},
];
