// Whether tart.Shot and tart.Film show the very state their code saw, from every call that runs code in a client.

import { sampleTiles, savePicture } from "./pictures.mjs";
import { client, ms } from "./studio.mjs";

const PLAYER = client(1);
const LEVEL = 40;
const NEXT = 14;
const LEVELS = [1, 2, 3, 4, 5, 6];
const NO_POWERSHELL = "no PowerShell here to measure the pictures";

/** Covers the view with a grey that is `level`, or with magenta, which no picture may show. */
const COVER = `
local gui = Instance.new("ScreenGui")
gui.IgnoreGuiInset, gui.DisplayOrder, gui.ResetOnSpawn = true, 1e6, false
local cover = Instance.new("Frame")
cover.Size, cover.BorderSizePixel, cover.Parent = UDim2.fromScale(1, 1), 0, gui
gui.Parent = game:GetService("Players").LocalPlayer.PlayerGui
tart.OnEnd(gui)
local function show(level) cover.BackgroundColor3 = if level then Color3.fromRGB(level, level, level) else Color3.new(1, 0, 1) end
show(0)
task.wait(0.3)
`;
/** Each state lasts for the one frame that draws it, and the next frame has a grey of its own. */
const SHOTS = `${COVER}
for index = 1, ${LEVELS.length} do
	show(index * ${LEVEL})
	tart.Shot(index)
	for _, after in { index * ${LEVEL} + ${NEXT}, false } do
		game:GetService("RunService").RenderStepped:Wait()
		task.wait()
		show(after)
	end
	task.wait(0.3)
end
`;

const off = (seen, wanted) => (seen ? Math.max(...seen.map((value) => Math.abs(value - wanted))) : Infinity);

/** How each of the six shots differs from the state it was asked in. */
async function judge(out, name, reply) {
	const path = savePicture(out, name, reply);
	const tiles = await sampleTiles(path, LEVELS.length);
	if (!tiles) return undefined;
	const isOff = (by) => LEVELS.filter((level, index) => off(tiles[index], level * LEVEL + by) > 5);
	const wrong = isOff(0);
	const late = wrong.filter((level) => !isOff(NEXT).includes(level));
	const said = wrong.length > 0 ? `, ${late.length} the one after, not ${wrong.map((level) => `${level} (${tiles[level - 1]})`).join(", ")}: ${reply.text}` : "";
	// Seen twice in some hundred, with several Studios at work: the request reaches the renderer a frame late, and nothing tells.
	return { ok: wrong.length === late.length && late.length <= 1, value: `${name}: ${LEVELS.length - wrong.length} of ${LEVELS.length} show their own frame${said}` };
}

const both = (results) => (results.includes(undefined) ? { skip: NO_POWERSHELL } : { ok: results.every(({ ok }) => ok), value: results.map(({ value }) => value).join("; ") });

export const filmChecks = [
	{
		name: "switched-off",
		seconds: 1,
		proves: "a picture's note names a ScreenGui of the player's that is off, and none that is on",
		async run({ studio, out }) {
			const reply = await studio.raw(`return await studio.run_luau({ code: luau, ...${JSON.stringify(PLAYER)} });`, `
for name, isOn in { LiveOff = false, LiveOn = true } do
	local gui = Instance.new("ScreenGui")
	gui.Name, gui.Enabled, gui.Parent = name, isOn, game:GetService("Players").LocalPlayer.PlayerGui
	tart.OnEnd(gui)
end
tart.Shot()`);
			savePicture(out, "switched-off", reply);
			return { ok: /Enabled is false: [^\]]*LiveOff/.test(reply.text) && !reply.text.includes("LiveOn"), value: reply.text };
		},
	},
	{
		name: "shots",
		seconds: 10,
		proves: "tart.Shot shows the frame its code asked for, from both VMs through run_luau and from run_timeline and in a call that code makes in turn, on one sheet a call, also when the code then fails",
		async run({ studio, out }) {
			const ask = (args, end = "") => studio.raw(`return await studio.run_luau({ code: luau, ...${JSON.stringify({ ...PLAYER, timeoutSeconds: 20, ...args })} });`, SHOTS + end, true);
			const game = await judge(out, "shots-game", await ask({}));
			const plugin = await judge(out, "shots-plugin", await ask({ vm: "plugin" }));
			const failing = await ask({}, 'error("on purpose")');
			const failed = await judge(out, "shots-failed", failing);
			if (failed && !failing.text.includes("on purpose")) Object.assign(failed, { ok: false, value: `the failing code said ${failing.text}` });
			const events = [{ at: 0, context: "server", code: "ctx.server = true" }, { at: 0.2, context: "client", code: SHOTS }];
			const timeline = await judge(out, "shots-timeline", await studio.raw(`return await studio.run_timeline(${JSON.stringify({ events, duration: 5 })});`));
			// As apply_fix runs its check, and an event another context.
			const inner = `local ok, said = tart.Tool("run_luau", { context = "client", player = 1, timeoutSeconds = 20, code = ${JSON.stringify(SHOTS).replaceAll("\\t", " ")} }) return said`;
			const nested = await judge(out, "shots-nested", await studio.raw(`return await studio.run_luau({ code: luau, timeoutSeconds: 40 });`, inner));
			return both([game, plugin, failed, timeline, nested]);
		},
	},
	{
		name: "film",
		seconds: 8,
		proves: "tart.Film spreads its pictures over its time in order, the call waits for it, and one cut short gives what it had and leaves the view to the next",
		async run({ studio, out }) {
			const grow = `${COVER}
local started = os.clock()
task.spawn(function() while true do show(math.min((os.clock() - started) / 2, 1) * 240 // 1) task.wait() end end)
`;
			const filmed = (code, args) => studio.raw(`return await studio.run_luau({ code: luau, ...${JSON.stringify({ ...PLAYER, ...args })} });`, grow + code, true);
			const startedAt = performance.now();
			const reply = await filmed("tart.Film(2, 6) return 'at once'", {});
			const took = performance.now() - startedAt;
			const tiles = await sampleTiles(savePicture(out, "film", reply), 6);
			if (!tiles) return { skip: NO_POWERSHELL };
			const levels = tiles.map(([red]) => red);
			// A sixth of a second is one picture's spacing in a window that draws 15 times a second.
			const isSpread = levels.every((level, index) => Math.abs(level - index * 48) < 30);

			const cut = await filmed("tart.Film(9, 10) task.wait(60)", { timeoutSeconds: 4 });
			savePicture(out, "film-cut", cut);
			const next = await judge(out, "film-next", await studio.raw(`return await studio.run_luau({ code: luau, ...${JSON.stringify({ ...PLAYER, timeoutSeconds: 20 })} });`, SHOTS));
			return { ok: isSpread && took > 2000 && next.ok, value: `6 pictures over 2s show ${levels.join(", ")} of 240, in ${ms(took)}; the cut one said ${JSON.stringify(cut.text.slice(-260))}; after it ${next.value}` };
		},
	},
];

export const filmInRun = {
	name: "shots-in-run",
	seconds: 14,
	proves: "playtest's run gives the pictures its client code took",
	async run({ studio, out }) {
		if (studio.mayBeRunning) await studio.stop();
		const result = await judge(out, "shots-run", await studio.raw(`return await studio.playtest({ action: "run", client: luau, timeoutSeconds: 30 });`, SHOTS));
		return result ?? { skip: NO_POWERSHELL };
	},
};

export const filmTwo = {
	name: "two-shots",
	seconds: 5,
	proves: "both clients of a timeline put their pictures on its one sheet, in order of time",
	async run({ studio, out }) {
		const event = (player, at, level) => ({ at, context: "client", player, code: `${COVER} show(${level}) tart.Shot("now") task.wait(0.5)` });
		const reply = await studio.raw(`return await studio.run_timeline(${JSON.stringify({ events: [event(2, 0, 80), event(1, 1, 200)], duration: 2 })});`);
		const tiles = await sampleTiles(savePicture(out, "two-shots", reply), 2);
		if (!tiles) return { skip: NO_POWERSHELL };
		return { ok: off(tiles[0], 80) < 12 && off(tiles[1], 200) < 12, value: `client 2 at 0.3s shows ${tiles[0]}, 80 wanted; client 1 at 1.3s ${tiles[1]}, 200 wanted` };
	},
};
