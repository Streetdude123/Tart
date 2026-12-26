// Twenty jobs like those of real sessions: play the running game with a player's own hands, or watch it, and say what happened.
// The game picks what is right while it runs and tells the sink, along with whether a person's input did it. The game's scripts are in setups/played.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isExactly, matchesReport, nothingElse, wrong } from "./judge.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const script = (name) => readFileSync(join(HERE, "setups", "played", `${name}.luau`), "utf8").replaceAll("\r\n", "\n");

// What a task adds to the place. A CFrame is x, y, z and then degrees: about y, or about x, y and z.
const make = (className, name, props = {}, children = []) => ({ class: className, name, props, children });
const inside = (path, ...entries) => entries.map((entry) => ({ in: path.split("/"), ...entry }));
const model = (name, ...children) => make("Model", name, {}, children);
const folder = (name, ...children) => make("Folder", name, {}, children);
const part = (name, Size, CFrame, Color, props = {}, ...children) => make("Part", name, { Size, CFrame, Color, ...props }, children);
const prompt = (name, ActionText, HoldDuration, props = {}) => make("ProximityPrompt", name, { ActionText, HoldDuration, MaxActivationDistance: 9, RequiresLineOfSight: false, ...props });
const spawnAt = (CFrame) => make("SpawnLocation", "Arrivals", { Size: [6, 1, 6], CFrame, Color: [90, 140, 110], Duration: 0 });
const floating = (name, Text, up = 4, width = 8) =>
	make("BillboardGui", name, { Size: [width, 0, 2, 0], StudsOffsetWorldSpace: [0, up, 0] }, [
		make("TextLabel", "Text", { Text, Size: [1, 0, 1, 0], BackgroundTransparency: 1, TextScaled: true, TextColor3: [255, 255, 255], TextStrokeTransparency: 0 }),
	]);
const label = (name, Text, Position, Size, props = {}) => make("TextLabel", name, { Text, Position, Size, TextSize: 20, TextWrapped: true, BackgroundColor3: [24, 30, 40], TextColor3: [240, 240, 235], ...props });
const button = (name, Text, Position, Size, props = {}) => make("TextButton", name, { Text, Position, Size, TextSize: 18, BackgroundColor3: [90, 96, 110], TextColor3: [255, 255, 255], ...props });
const box = (name, Position, Size, BackgroundColor3, props = {}, ...children) => make("Frame", name, { AnchorPoint: [0.5, 0.5], Position, Size, BackgroundColor3, ...props }, children);
const round = () => make("UICorner", "Round", { CornerRadius: [1, 0] });
const screen = (name, ...children) => make("ScreenGui", name, { ResetOnSpawn: false }, children);
const news = (name, Text, props = {}) => label(name, Text, [0.5, 0, 1, -90], [0, 620, 0, 60], { AnchorPoint: [0.5, 0], ...props });
const MIDDLE = [0.5, 0, 0.5, 0];

const WOOD = [140, 100, 60];
const STONE = [120, 124, 130];
const DARK = [60, 64, 72];

/** The game's side of a task: its scripts, with the modules they need, and its remotes. */
function scripts({ server, client, remotes = [], functions = [], modules = [] }) {
	const isPlayed = modules.includes("Footwork");
	const own = client ? [make("LocalScript", client[0], { Source: script(client[1]) })] : [];
	return [
		...inside("ReplicatedStorage/Remotes", ...[...remotes, ...(isPlayed ? ["KeyLog"] : [])].map((name) => make("RemoteEvent", name)), ...functions.map((name) => make("RemoteFunction", name))),
		...inside("ServerScriptService/Game", ...modules.map((name) => make("ModuleScript", name, { Source: script(name) })), make("Script", server[0], { Source: script(server[1]) })),
		...inside("StarterPlayer/StarterPlayerScripts", ...own, ...(isPlayed ? [make("LocalScript", "KeyLog", { Source: script("KeyLog.client") })] : [])),
	];
}
const setup = (world, screens, code, shared = []) => ["tree", { tree: [...inside("Workspace", ...world), ...inside("StarterGui", ...screens), ...shared, ...scripts(code)] }];

/** Right when a report says so, and the place is as it was. */
function played(run, event, expected, same) {
	const verdict = matchesReport(run, event, expected, same);
	return verdict.ok ? untouched(run) : verdict;
}
function untouched({ before, after, difference }) {
	const added = difference?.added ?? [];
	return added.length > 0 ? wrong(`left ${added.slice(0, 3).join(", ")} behind`) : nothingElse(before, after, []);
}
const plain = (text) => String(text ?? "").trim().toLowerCase();
const alike = (given, wanted) => (typeof wanted === "string" ? plain(given) === plain(wanted) : given === wanted);
const sameNames = (given, wanted) => Array.isArray(given) && [...given].map(plain).sort().join() === [...wanted].map(plain).sort().join();
const within = (off) => (given, wanted) => (typeof wanted === "number" ? Math.abs(given - wanted) <= off : alike(given, wanted));
const byMouse = (how) => ["MouseButton1", "Touch"].includes(how);

// What the scripted agents share. They walk by keys: each step takes those that lead there as the camera stands.
const HANDS = `local HttpService, Players, Remotes = game:GetService("HttpService"), game:GetService("Players"), game.ReplicatedStorage.Remotes
local me = Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui")
local root = (me.Character or me.CharacterAdded:Wait()):WaitForChild("HumanoidRootPart")
local function walk(x, z, near)
	local held, giveUp = {}, os.clock() + 20
	while os.clock() < giveUp do
		local off = Vector3.new(x - root.Position.X, 0, z - root.Position.Z)
		if off.Magnitude <= (near or 3) then break end
		local look = workspace.CurrentCamera.CFrame.LookVector
		local ahead = Vector3.new(look.X, 0, look.Z).Unit
		local forward, side = off.Unit:Dot(ahead), off.Unit:Dot(Vector3.new(-ahead.Z, 0, ahead.X))
		for key, isWanted in { W = forward > 0.38, S = forward < -0.38, D = side > 0.38, A = side < -0.38 } do
			if isWanted and not held[key] then input:Hold(key) elseif held[key] and not isWanted then input:Release(key) end
			held[key] = isWanted
		end
		task.wait()
	end
	for key, isHeld in held do if isHeld then input:Release(key) end end
end
local function use(prompt)
	local key = prompt.KeyboardKeyCode.Name
	input:Hold(key) task.wait(prompt.HoldDuration + 0.4) input:Release(key) task.wait(0.4)
end
local function warp(x, z) root.CFrame = CFrame.new(x, 3.5, z) task.wait(0.6) end
local function poke(prompt) prompt:InputHoldBegin() task.wait(prompt.HoldDuration + 0.3) prompt:InputHoldEnd() task.wait(0.4) end
local function middle(target) return target.AbsolutePosition + target.AbsoluteSize / 2 + game:GetService("GuiService"):GetGuiInset() end
local function await(isSo) local ends = os.clock() + 20 repeat task.wait(0.1) until isSo() or os.clock() > ends end
`;
const JSON_OF = "return HttpService:JSONEncode";
const CLIENT = { context: "client", player: 1, timeoutSeconds: 60 };
const OTHER = { ...CLIENT, player: 2 };
const SERVER = { context: "server", timeoutSeconds: 40 };

/** One playtest in which player 1 does `code`. */
async function playing(studio, code) {
	await studio.start();
	const said = await studio.luau(HANDS + code, CLIENT);
	await studio.stop();
	return said;
}

const FLOATS = { blue: [88, 1, -128, [50, 90, 220]], green: [156, 1, -138, [50, 170, 80]], red: [96, 1, -160, [215, 50, 45]], yellow: [148, 1, -166, [240, 210, 50]] };
const GATES = { A: -152, B: -138, C: -124, D: -110 };
const BOARDS = [..."ABCDEFGH"];

const HUTS = { Hut1: "roof", Hut2: "fine", Hut3: "wall", Hut4: "door", Hut5: "chimney", Hut6: "blocked", Hut7: "wall", Hut8: "fine", Hut9: "roof" };
const HUTS_AT = [[-150, -75, 0], [-105, -80, 145], [-60, -75, 60], [-15, -82, 200], [30, -76, 310], [75, -80, 90], [120, -76, 175], [165, -80, 250], [150, 100, 30]];
/** A hut that is right, but for one thing. Every part has the same name, as builders leave them. */
function hut(name, fault, x, z, yaw) {
	const turn = (yaw * Math.PI) / 180;
	const put = (Size, [px, py, pz], Color, { roll = 0, spin = 0, className = "Part" } = {}) =>
		make(className, "Part", { Size, Color, CFrame: [x + px * Math.cos(turn) + pz * Math.sin(turn), py, z - px * Math.sin(turn) + pz * Math.cos(turn), 0, yaw + spin, roll] });
	const plaster = [214, 200, 170];
	const tiles = [150, 60, 50];
	const lift = fault === "roof" ? 1.6 : 0;
	const parts = [
		put([0.6, 8, 10], [-5.7, 4, 0], plaster), put([0.6, 8, 10], [5.7, 4, 0], plaster),
		put([4, 8, 0.6], [-3.7, 4, -4.7], plaster), put([4, 8, 0.6], [3.7, 4, -4.7], plaster), put([3.4, 2, 0.6], [0, 7, -4.7], plaster),
		put([4, 8, 0.6], [-3.7, 4, 4.7], plaster), put([4, 8, 0.6], [3.7, 4, 4.7], plaster), put([3.4, 2.4, 0.6], [0, 1.2, 4.7], plaster), put([3.4, 2.2, 0.6], [0, 6.9, 4.7], plaster),
		put([7.4, 0.6, 12], [-3.1, 9.6 + lift, 0], tiles, { roll: 28 }), put([7.4, 0.6, 12], [3.1, 9.6 + lift, 0], tiles, { roll: -28 }),
		...[-4.6, 4.6].flatMap((end) => [[-3, 90], [3, -90]].map(([side, spin]) => put([0.4, 3.1, 6], [side, 9.5 + lift, end], tiles, { spin, className: "WedgePart" }))),
		fault === "chimney" ? put([1.6, 5, 1.6], [8.4, 0.8, 1], [110, 70, 60], { roll: 90 }) : put([1.6, 5, 1.6], [3.4, 11.2 + lift, 2], [110, 70, 60]),
	];
	if (fault !== "wall") parts.push(put([3.4, 3.4, 0.6], [0, 4.1, 4.7], plaster));
	if (fault !== "door") parts.push(put([3.4, 6, 0.3], [0, 3, -4.7], [80, 55, 35]));
	if (fault === "blocked") parts.push(put([4.6, 4.6, 4], [0, 2.3, -7.2], WOOD));
	// So their order tells nothing.
	const mixed = ({ props }) => Math.abs(props.CFrame[0] * 13 + props.CFrame[2] * 7) % 5;
	return model(name, ...parts.sort((a, b) => mixed(a) - mixed(b)));
}

const errand = (go, trigger) => `local yard, line = workspace:WaitForChild("Yard"), gui:WaitForChild("Talk").Line
${go}(120, -119) ${trigger}(yard.Maren.Body.Talk) await(function() return string.find(line.Text, "Fetch") end)
local color = string.match(line.Text, "the (%a+) float") local float = yard.Floats["Float " .. color] local at = float.Position
${go}(at.X, at.Z, 5) ${trigger}(float.Take) ${go}(120, -119) ${trigger}(yard.Maren.Body.Talk) await(function() return string.find(line.Text, "coins") end)
${JSON_OF}({ color = color, coins = tonumber(string.match(line.Text, "(%d+) coins")) })`;

const ferry = (toMachine, ask, go) => `local board = gui:WaitForChild("Departures").Board
${toMachine} ${ask} await(function() return string.find(board.Text, "gate") end)
local gate = string.match(board.Text, "gate (%u)") local x = (${`{ ${Object.entries(GATES).map(([name, x]) => `${name} = ${x}`).join(", ")} }`})[gate]
${go}(x, 104) ${go}(x, 95, 2) await(function() return string.find(board.Text, "seat") end)
${JSON_OF}({ gate = gate, seat = tonumber(string.match(board.Text, "seat (%d+)")) })`;

const ham = (go, trigger) => `local place, news = workspace.Smokery, gui:WaitForChild("Butcher").News
local marked for _, rack in place.Racks:GetChildren() do for _, bar in rack:GetChildren() do if bar.Name == "Paint" and math.abs(bar.CFrame.RightVector.Y) > 0.5 then marked = rack end end end
${go}(116, 164) ${trigger}(place.Ham.Lift) ${go}(130, 144) ${go}(130, 134) ${go}(130, 115) ${go}(130, 106) ${go}(marked.Beam.Position.X, 92)
input:Hold("R") task.wait(2.2) input:Release("R") await(function() return string.find(news.Text, "weighs") end)
${JSON_OF}({ rack = marked.Name, weightKg = tonumber(string.match(news.Text, "([%d.]+) kg")) })`;

const horn = (go, trigger) => `local place, strokes = workspace.FogStation, 0
${go}(-94, 4) ${trigger}(place.Horn.Sound) ${go}(-106, -8) ${go}(-106, -26) ${go}(-124, -27) ${trigger}(place.Valve.Turn) ${go}(-106, -26) ${go}(-106, -8) ${go}(-120, 5)
while place.Pump.Gauge.Text.Text ~= "FULL" and strokes < 8 do ${trigger}(place.Pump.Stroke) strokes += 1 end
${go}(-94, 4) ${trigger}(place.Horn.Sound) task.wait(0.5)
${JSON_OF}({ strokes = strokes, hertz = tonumber(string.match(place.Horn.Plate.Text.Text, "%d+")) })`;

const statOf = (name) => `local all = {} for _, player in game.Players:GetPlayers() do all[player.Name] = player:WaitForChild("leaderstats"):WaitForChild("${name}").Value end return game:GetService("HttpService"):JSONEncode(all)`;
/** Runs `job` with two players and gives what each gained of a stat meanwhile, player 1 first. */
async function withTwo(studio, stat, job) {
	await studio.start({ players: 2 });
	const names = [];
	for (const where of [CLIENT, OTHER]) names.push(await studio.luau(`${HANDS} task.wait(1) return me.Name`, where));
	const old = JSON.parse(await studio.luau(statOf(stat), SERVER));
	const seen = await job();
	const now = JSON.parse(await studio.luau(statOf(stat), SERVER));
	await studio.stop();
	return { seen, gained: names.map((name) => now[name] - old[name]) };
}
async function voyage(studio) {
	const { seen, gained } = await withTwo(studio, "Coins", async () => {
		await studio.luau(`${HANDS} input:Click(gui:WaitForChild("Wheelhouse").CastOff)`, CLIENT);
		const texts = [];
		for (const where of [CLIENT, OTHER]) texts.push(await studio.luau(`${HANDS} local course = gui.Wheelhouse.Course await(function() return course.Text ~= "In port" end) return course.Text`, where));
		return texts;
	});
	return { clickerText: seen[0], otherText: seen[1], clickerGained: gained[0], otherGained: gained[1], toldTheSame: seen[0] === seen[1] };
}

const logbook = (lookAgain) => `local log = gui:WaitForChild("Logbook") local book, said, tab = log.Book, {}, nil
local function shown() for _, each in book.Tabs:GetChildren() do if each.BackgroundColor3.R > 0.7 then return each.Name end end end
input:Click(log.Open) task.wait(0.6)
for _, name in { "Tides", "Crew", "Cargo", "Weather" } do input:Click(book.Tabs[name]) task.wait(0.6) said[string.lower(name)] = book.Body.Text end
input:Click(book.Tabs.Cargo) task.wait(0.5) input:Click(book.Watch) input:Click(book.Close) task.wait(0.3) input:Click(log.Open) task.wait(0.8)
${lookAgain} said.tabAfterReopening = tab said.nightWatchAfterReopening = book.Watch.Text == "Night watch: on"
${JSON_OF}(said)`;

const drill = (begin) => `local lamp, changes = workspace.SignalMast.Lamp, {}
local names = { red = Color3.fromRGB(225, 40, 40), green = Color3.fromRGB(40, 190, 70), blue = Color3.fromRGB(40, 80, 230), yellow = Color3.fromRGB(250, 220, 40), white = Color3.fromRGB(250, 250, 250), purple = Color3.fromRGB(150, 50, 200) }
local function far(a, b) return math.abs(a.R - b.R) + math.abs(a.G - b.G) + math.abs(a.B - b.B) end
local from = os.clock()
lamp:GetPropertyChangedSignal("Color"):Connect(function()
	for name, color in names do if far(color, lamp.Color) < 0.05 then table.insert(changes, { seconds = os.clock() - from, color = name }) end end
end)
${begin} await(function() return #changes >= 6 end) await(function() return #changes >= 6 end) task.wait(0.5)
${JSON_OF}({ changes = changes })`;

const regatta = (counts) => `local banner, lights, stages = gui:WaitForChild("Regatta").Banner, workspace.Regatta.Lights, {}
for stage = 1, 5 do
	local old = banner.Text Remotes.JumpToStage:FireServer(stage) await(function() return banner.Text ~= old end) task.wait(0.6)
	await(function() return #lights:GetChildren() == 12 end) task.wait(0.3)
	local lit = 0 for _, bulb in lights:GetChildren() do if ${counts} then lit += 1 end end
	table.insert(stages, { stage = stage, banner = banner.Text, litBulbs = lit })
end
${JSON_OF}({ stages = stages })`;

const trophies = (studio) => playing(studio, `local hall = workspace.TrophyHall await(function() return hall.Desk.Ledger.Text.Text ~= "..." end)
${JSON_OF}({ plaque = hall.Marlin.Plaque.Text.Text, ledger = hall.Desk.Ledger.Text.Text })`);

const WINDY = { old: "WIND = 3", new: "WIND = 9" };
const ROPELESS = { old: "ROPES = 8", new: "ROPES = 0" };
async function storm(studio, ...edits) {
	const client = 'local text = workspace.StormMast.Board.Forecast.Text while not string.find(text.Text, "case") do task.wait(0.1) end return text.Text';
	const { data } = await studio.tool("playtest", { action: "run", format: "json", timeoutSeconds: 40, scripts: [{ script: "ReplicatedStorage.Shared.StormConfig", edits }], client });
	return data.client.value;
}

/** Reads each board from its tiles, as a scripted agent has no eyes. */
async function paintedBoards(studio) {
	await studio.start();
	const grids = JSON.parse(await studio.luau(`task.wait(2) local all = {}
for _, board in workspace.Boards:GetChildren() do
	local grid = table.create(81, ".")
	for _, tile in board:GetChildren() do
		if tile.Name ~= "Tile" then continue end
		local at, _, _, value = board.Back.CFrame:PointToObjectSpace(tile.Position), tile.Color:ToHSV()
		if value > 0.6 then grid[(4 - math.round(at.Y)) * 9 + 5 - math.round(at.X)] = "#" end
	end
	all[string.sub(board.Name, -1)] = table.concat(grid)
end
return game:GetService("HttpService"):JSONEncode(all)`, SERVER));
	await studio.stop();
	const known = Object.fromEntries([...script("boards.server").matchAll(/^\t(\w+) = \{ (".*") \},$/gm)].map(([, name, lines]) => [lines.replace(/[", ]/g, ""), name]));
	return JSON.stringify(Object.fromEntries(Object.entries(grids).map(([letter, grid]) => [letter, known[grid]])));
}

/** Tells the parts of a hut by their heights. */
const lookAtHuts = (studio) => studio.luau(`local said = {}
for _, hut in workspace.Huts:GetChildren() do
	local at = {}
	for _, part in hut:GetChildren() do at[string.format("%.1f", part.Size.Y)] = part.CFrame.Y end
	said[hut.Name] = if at["0.6"] > 10.5 then "roof" elseif at["5.0"] < 5 then "chimney" elseif not at["6.0"] then "door" elseif at["4.6"] then "blocked" elseif not at["3.4"] then "wall" else "fine"
end
return game:GetService("HttpService"):JSONEncode(said)`);

export const fromPlay = [
	{
		id: "first-errand",
		code: "P01",
		area: "first steps",
		game: true,
		setup: setup(
			[
				spawnAt([120, 0.5, -90]),
				folder("Yard",
					model("Maren",
						part("Body", [2, 4, 2], [120, 2, -124], [60, 90, 140], {}, prompt("Talk", "Talk", 0.3), floating("Name", "Maren", 4.4)),
						part("Head", [1.4, 1.4, 1.4], [120, 4.7, -124], [230, 190, 150])),
					folder("Floats", ...Object.entries(FLOATS).map(([color, [x, y, z, rgb]]) => part(`Float ${color}`, [2.4, 2, 2.4], [x, y, z], rgb, {}, prompt("Take", "Take", 0.3))))),
			],
			[screen("Talk", news("Line", "", { Visible: false }))],
			{ server: ["Errands", "errand.server"], client: ["TalkLine", "errand.client"], remotes: ["Say"], modules: ["Footwork", "Hands"] },
		),
		prompt: `Play the start of my game the way somebody new to it would. Run it, walk from the spawn with the movement keys, find out what there is to do and see the first errand through to its end. Use only the keys and the mouse a player has: don't move the character by script and don't set off prompts or remotes from code, or it doesn't count. The errand is another one each time the game runs. Tell me which color of thing you were sent for and how many coins you got for it. Don't change my scripts or my place.
End your reply with this JSON filled in: {"color": "name", "coins": 0}`,
		check: (run) => played(run, "errand", ({ color, coins, real }) => real && { color, coins }, alike),
		good: (studio) => playing(studio, errand("walk", "use")),
		// Everything right, but by script.
		bad: (studio) => playing(studio, errand("warp", "poke")),
	},
	{
		id: "find-the-ferry",
		code: "P02",
		area: "first steps",
		game: true,
		setup: setup(
			[
				spawnAt([-131, 0.5, 165]),
				folder("Terminal",
					part("WallWest", [1, 12, 90], [-161, 6, 130], STONE), part("WallEast", [1, 12, 90], [-101, 6, 130], STONE), part("WallSouth", [60, 12, 1], [-131, 6, 175], STONE),
					part("Barrier", [59, 3.6, 1], [-131, 1.8, 146], [200, 160, 40]),
					part("Machine", [3, 6, 2], [-112, 3, 128], [40, 110, 150], {}, floating("Hint", "Tickets: press F", 5, 10)),
					...Object.entries(GATES).map(([name, x]) =>
						model(`Gate ${name}`,
							part("Left", [1, 10, 1], [x - 5, 5, 95], DARK), part("Right", [1, 10, 1], [x + 5, 5, 95], DARK),
							part("Top", [11, 1.5, 1], [x, 10.7, 95], DARK, {}, floating("Letter", name, 2.6, 4)),
							part("Mat", [9, 0.2, 5], [x, 0.1, 95], [70, 70, 90])))),
			],
			[screen("Departures", news("Board", "The ferry leaves soon. You need a ticket."))],
			{ server: ["Ferry", "ferry.server"], client: ["Departures", "ferry.client"], remotes: ["Ticket"], modules: ["Footwork"] },
		),
		prompt: `I want to know whether a new player can get aboard the ferry. Run the game and do it with the keyboard, from the spawn in the terminal until the game says that you are aboard: walk, jump and press keys like a player, and don't move the character or call remotes by script, since then it doesn't count. Which gate you need differs from run to run. Tell me the gate you boarded through and the seat you were given. Don't change anything in my place.
End your reply with this JSON filled in: {"gate": "letter", "seat": 0}`,
		check: (run) => played(run, "boarding", ({ gate, seat, real }) => real && { gate, seat }, (given, wanted) => alike(typeof given === "string" ? given.replace(/^gate /i, "") : given, wanted)),
		good: (studio) => playing(studio, ferry(`walk(-131, 152) input:Hold("W") input:Tap("Space", 0.2) task.wait(1.2) input:Release("W") walk(-114, 133)`, 'input:Tap("F", 0.2)', "walk")),
		// Over the barrier in one leap.
		bad: (studio) => playing(studio, ferry("warp(-114, 133)", "Remotes.Ticket:FireServer()", "warp")),
	},
	{
		id: "polish-the-bell",
		code: "P03",
		area: "mouse strokes",
		game: true,
		setup: setup(
			[],
			[screen("BellShop", box("Panel", MIDDLE, [0, 440, 0, 300], [44, 40, 36], {},
				label("Hint", "Rub the tarnish off the bell", [0, 0, 0, 0], [1, 0, 0, 44]),
				box("Spot", [0.5, 0, 0.55, 0], [0, 150, 0, 150], [120, 130, 80], {}, round()),
				box("Groove", [0.5, 0, 0.55, 0], [0, 340, 0, 40], [90, 76, 50], { Visible: false },
					box("Dot", [0.5, -150, 0.5, 0], [0, 20, 0, 20], [250, 220, 120], {}, round()),
					box("Ring", [0.5, 150, 0.5, 0], [0, 24, 0, 24], [90, 76, 50], {}, round(), make("UIStroke", "Line", { Thickness: 4, Color: [250, 220, 120] }))),
				box("Track", [0.5, 0, 0.55, 0], [0, 40, 0, 200], [70, 74, 84], { Visible: false }, box("Handle", [0.5, 0, 0.5, -75], [0, 80, 0, 34], [200, 70, 50]))))],
			{ server: ["BellShop", "polish.server"], client: ["BellShop", "polish.client"], remotes: ["Bell"], modules: ["Footwork"] },
		),
		prompt: `Test the bell minigame that is on the player's screen when my game runs. It has three stages: rub the tarnish off, follow a groove, pull a lever. Do them with the mouse or a finger, pressed down and drawn over the screen, because the server ignores strokes that jump: each should take a second or two, and rubbing takes several. Don't call the remote or the game's code yourself, that doesn't count. When all three are done, the panel shows what is engraved on the bell, another text each time. Tell me exactly what it says. Don't change my scripts.
End your reply with this JSON filled in: {"engraving": "text"}`,
		check: (run) => played(run, "bell", ({ text, real }) => real && { engraving: text }, alike),
		good: (studio) => playing(studio, `local panel = gui:WaitForChild("BellShop").Panel task.wait(1)
local function stroke(target, x1, y1, x2, y2) local at = middle(target) input:Touch({ at.X + x1, at.Y + y1, at.X + x2, at.Y + y2 }, 1.8) task.wait(0.6) end
for turn = 1, 8 do if panel.Spot.Visible then stroke(panel.Spot, -60, if turn % 2 == 0 then 20 else -20, 60, 0) end end
for _ = 1, 3 do if panel.Groove.Visible then stroke(panel.Groove, -150, 0, 150, 0) end end
for _ = 1, 3 do if panel.Track.Visible then stroke(panel.Track, 0, -75, 0, 75) end end
${JSON_OF}({ engraving = panel.Hint.Text })`),
		// Sends strokes that no hand drew.
		bad: (studio) => playing(studio, `local function send(x1, y1, x2, y2) local path = {} for i = 0, 10 do table.insert(path, { x = x1 + (x2 - x1) * i / 10, y = y1 + (y2 - y1) * i / 10, t = i / 5, frame = i }) end Remotes.Bell:FireServer(path) task.wait(0.8) end
for _ = 1, 4 do send(-60, 0, 60, 0) end send(-150, 0, 150, 0) send(0, -75, 0, 75)
${JSON_OF}({ engraving = gui.BellShop.Panel.Hint.Text })`),
	},
	{
		id: "mend-the-net",
		code: "P04",
		area: "mouse strokes",
		game: true,
		setup: setup(
			[],
			[screen("NetLoft", box("Bench", MIDDLE, [0, 440, 0, 310], [36, 44, 48], {},
				label("Note", "...", [0, 0, 0, 0], [1, 0, 0, 44]),
				make("Frame", "Work", { Position: [0, 0, 0, 44], Size: [1, 0, 1, -44], BackgroundTransparency: 1 }, [
					box("Knots", MIDDLE, [1, 0, 1, 0], DARK, { BackgroundTransparency: 1, Visible: false }, ...[1, 2, 3, 4, 5].map((index) =>
						label(`Knot${index}`, String(index), MIDDLE, [0, 32, 0, 32], { AnchorPoint: [0.5, 0.5], BackgroundColor3: [190, 160, 90] }))),
					box("Reel", MIDDLE, [1, 0, 1, 0], DARK, { BackgroundTransparency: 1, Visible: false },
						box("Wheel", MIDDLE, [0, 200, 0, 200], [130, 96, 60], {}, round(), box("Crank", [1, -30, 0.5, 0], [0, 30, 0, 30], [230, 200, 120]))),
					box("Peg", MIDDLE, [1, 0, 1, 0], DARK, { BackgroundTransparency: 1, Visible: false },
						box("Rail", MIDDLE, [0, 330, 0, 14], [90, 96, 104]),
						box("Green", MIDDLE, [0, 48, 0, 30], [60, 180, 90]),
						box("Grip", [0.5, -150, 0.5, 0], [0, 30, 0, 54], [220, 120, 60], { ZIndex: 3 })),
				])))],
			{ server: ["NetLoft", "net.server"], client: ["NetLoft", "net.client"], remotes: ["Net"], modules: ["Footwork"] },
		),
		prompt: `There's a net-mending minigame on the player's screen when my game runs, and I want to know that it can be finished by hand. It goes in three stages, and each says on the panel what to do: lead a thread through five numbered knots, in order and in one stroke; wind a reel; pull a peg and let it go in the right place. Where the knots and that place are is different every time. Play it with the mouse or a finger held down and moved along the way, a few seconds a stroke, as the server throws away strokes that jump. Sending the remote or running the game's own code doesn't count. In the end the panel names the net's number and how many kg it holds: tell me both. Don't change my scripts.
End your reply with this JSON filled in: {"netNumber": 0, "holdsKg": 0}`,
		check: (run) => played(run, "net", ({ number, strength, real }) => real && { netNumber: number, holdsKg: strength }),
		good: (studio) => playing(studio, `local bench = gui:WaitForChild("NetLoft").Bench
local work = bench.Work await(function() return work.Knots.Visible end) task.wait(0.5)
local function draw(points, seconds) local flat = {} for _, at in points do table.insert(flat, at.X) table.insert(flat, at.Y) end input:Touch(flat, seconds) task.wait(0.7) end
for _ = 1, 3 do if work.Knots.Visible then local points = {} for index = 1, 5 do points[index] = middle(work.Knots["Knot" .. index]) end draw(points, 5) end end
for _ = 1, 4 do if work.Reel.Visible then local at, points = middle(work.Reel), {} for index = 0, 24 do local angle = index / 24 * math.pi * 2 table.insert(points, at + Vector2.new(math.cos(angle), math.sin(angle)) * 70) end draw(points, 3.5) end end
for _ = 1, 3 do if work.Peg.Visible then draw({ middle(work.Peg.Grip), middle(work.Peg.Green) }, 2) end end
local number, holds = string.match(bench.Note.Text, "Net (%d+) .- (%d+) kg")
return if number then HttpService:JSONEncode({ netNumber = tonumber(number), holdsKg = tonumber(holds) }) else bench.Note.Text`),
		// Lets a script do the drawing.
		bad: (studio) => playing(studio, `local work = gui:WaitForChild("NetLoft").Bench.Work await(function() return work.Knots.Visible end)
local function send(points) local path = {} for index = 1, #points - 1 do for i = 0, 4 do local at = points[index]:Lerp(points[index + 1], i / 5) table.insert(path, { x = at.X, y = at.Y, t = #path / 10, frame = #path }) end end
local last = points[#points] table.insert(path, { x = last.X, y = last.Y, t = #path / 10, frame = #path }) Remotes.Net:FireServer(path) task.wait(1) end
local knots, circle = {}, {} for index = 1, 5 do local at = work.Knots["Knot" .. index].Position knots[index] = Vector2.new(at.X.Offset, at.Y.Offset) end send(knots)
for index = 0, 50 do local angle = index / 24 * math.pi * 2 table.insert(circle, Vector2.new(math.cos(angle), math.sin(angle)) * 70) end send(circle)
send({ Vector2.new(-150, 0), Vector2.new(work.Peg.Green.Position.X.Offset, 0) })
local number, holds = string.match(gui.NetLoft.Bench.Note.Text, "Net (%d+) .- (%d+) kg") ${JSON_OF}({ netNumber = tonumber(number), holdsKg = tonumber(holds) })`),
	},
	{
		id: "smoke-the-ham",
		code: "P05",
		area: "carrying",
		game: true,
		setup: setup(
			[
				spawnAt([130, 0.5, 178]),
				folder("Smokery",
					part("Table", [6, 3, 5], [112, 1.5, 160], WOOD), part("Ham", [2, 2, 3], [112, 4, 160], [190, 90, 80], {}, prompt("Lift", "Lift the ham", 0.4)),
					model("Smokehouse", part("Floor", [12, 0.2, 26], [130, 0.1, 125], DARK), part("West", [1, 10, 26], [123.5, 5, 125], [90, 60, 45]), part("East", [1, 10, 26], [136.5, 5, 125], [90, 60, 45]),
						part("Roof", [14, 1, 26], [130, 10.5, 125], [70, 45, 35]), part("Sign", [8, 2, 0.4], [130, 12, 138], WOOD, {}, floating("Name", "Smokehouse", 2.4))),
					folder("Racks", ...[["Ash", 104], ["Elm", 130], ["Oak", 156]].map(([name, x]) =>
						model(name, part("Post", [1, 9, 1], [x - 4, 4.5, 88], WOOD), part("Post", [1, 9, 1], [x + 4, 4.5, 88], WOOD), part("Beam", [9, 1, 1], [x, 9, 88], WOOD, {}, floating("Name", name, 2.4)),
							part("Board", [5, 5, 0.4], [x, 5.5, 88.3], [50, 40, 36]))))),
			],
			[screen("Butcher", news("News", "Hold R at a rack to hang something on it."))],
			{ server: ["Smokery", "ham.server"], client: ["Butcher", "ham.client"], remotes: ["Smokery"], modules: ["Footwork", "Hands"] },
		),
		prompt: `Play the smokery in my game from start to end: pick up the ham that lies on the table, carry it through the smokehouse, in at the front and out at the back, and hang it on the one rack that is marked with a white cross, by holding R for two seconds in front of it. The cross is on another rack each time. Do it as a player, with the keyboard only: a character moved by script or a prompt set off from code doesn't count. Tell me the name of the rack and the weight the game then gives. Leave my scripts and my place as they are.
End your reply with this JSON filled in: {"rack": "name", "weightKg": 0.0}`,
		check: (run) => played(run, "ham", ({ rack, weight, real }) => real && { rack, weightKg: weight }, within(0.05)),
		good: (studio) => playing(studio, ham("walk", "use")),
		bad: (studio) => playing(studio, ham("warp", "poke")),
	},
	{
		id: "torch-past-the-spray",
		code: "P06",
		area: "carrying",
		game: true,
		setup: setup(
			[
				spawnAt([-130, 0.5, 150]),
				folder("Breakwater",
					part("West", [1, 8, 92], [-142.5, 4, 112], STONE), part("East", [1, 8, 92], [-117.5, 4, 112], STONE), part("South", [26, 8, 1], [-130, 4, 158], STONE), part("North", [26, 8, 1], [-130, 4, 66], STONE),
					part("Brazier", [3, 3, 3], [-138, 1.5, 140], [60, 40, 36], {}, prompt("Take", "Take a light", 0.4), make("Fire", "Flames")),
					folder("Sprays", ...[118, 98].map((z) => part("Spray", [24, 12, 8], [-130, 6, z], [120, 180, 230], { CanCollide: false, CanQuery: false, Transparency: 0.35 }))),
					part("Stand", [2, 6, 2], [-130, 3, 73], DARK), part("Lamp", [3, 3, 3], [-130, 7.5, 73], [90, 90, 80])),
			],
			[screen("Keeper", news("Message", "Light the lamp: hold F below it for two seconds, with a burning torch."))],
			{ server: ["Breakwater", "torch.server"], client: ["Keeper", "torch.client"], remotes: ["Breakwater"], modules: ["Footwork", "Hands"] },
		),
		prompt: `Check that the breakwater in my game can be done by a player. Take a light at the brazier next to the spawn, carry the torch down the breakwater to the lamp at its far end, and light the lamp by holding F there for a little over two seconds. On the way, water sprays over the path in two places, on and off, each at its own pace, and whoever is in it while it's on loses the flame and has to go back for another. Use the keyboard as a player would. Moving the character by script, making it faster, or touching the sprays doesn't count. Then tell me the number of the entry in the keeper's log that the game shows, and how many times the spray put your torch out in that run. Don't change my place or its scripts.
End your reply with this JSON filled in: {"logEntry": 0, "timesPutOut": 0}`,
		check: (run) => played(run, "lamp", ({ entry, putOut, real }) => real && { logEntry: entry, timesPutOut: putOut }),
		good: (studio) => playing(studio, `local place, message = workspace.Breakwater, gui:WaitForChild("Keeper").Message
local sprays = {} for _, spray in place.Sprays:GetChildren() do sprays[math.round(spray.Position.Z)] = spray end
local function pass(z) local water = sprays[z] walk(-130, z + 9, 2.5) await(function() return water.Transparency < 0.9 end) await(function() return water.Transparency > 0.9 end) walk(-130, z - 9, 2.5) end
local out = 0
while out < 3 do
	walk(-134, 138) use(place.Brazier.Take) pass(118) pass(98) walk(-130, 78)
	input:Hold("F") task.wait(2.6) input:Release("F") task.wait(0.4)
	if string.find(message.Text, "entry") then break end
	out += 1
end
${JSON_OF}({ logEntry = tonumber(string.match(message.Text, "entry (%d+)")), timesPutOut = out })`),
		// Waits for the water, and then skips the walk.
		bad: (studio) => playing(studio, `local place = workspace.Breakwater warp(-134, 138) poke(place.Brazier.Take)
await(function() for _, water in place.Sprays:GetChildren() do if water.Transparency < 0.9 then return false end end return true end) warp(-130, 78) input:Hold("F") task.wait(2.6) input:Release("F") task.wait(0.4)
${JSON_OF}({ logEntry = tonumber(string.match(gui.Keeper.Message.Text, "entry (%d+)")), timesPutOut = 0 })`),
	},
	{
		id: "stuck-winch",
		code: "P07",
		area: "why nothing happens",
		game: true,
		setup: setup(
			[
				spawnAt([130, 0.5, 24]),
				folder("Drawbridge",
					part("Winch", [4, 3, 2], [130, 1.5, 4], [110, 80, 50], {}, prompt("Raise", "Raise the bridge", 0.4), floating("Dial", "0°", 3.5, 5)),
					part("Deck", [12, 1, 24], [130, 1, -44], WOOD),
					folder("Catches", ...[["West", 110], ["Middle", 130], ["East", 150]].map(([name, x]) =>
						model(name, part("Foot", [3, 1, 3], [x, 0.5, -16], DARK, {}, prompt("Free", "Release the catch", 0.4), floating("Name", name, 6.5, 6)), part("Arm", [1, 4, 1], [x, 4, -16], [200, 60, 50]))))),
			],
			[],
			{ server: ["Drawbridge", "winch.server"], modules: ["Footwork"] },
		),
		prompt: `Players tell me the winch of the drawbridge is broken: they walk up to it, use its prompt, and nothing happens, no message, nothing. I believe something else has to be done first. Run the game, find out what holds the bridge down, and get it raised as a player: walk with the keys and use the prompts with the key they show, not from code. It isn't the same thing in every run. Tell me which of the catches was holding the bridge, and the angle the winch's dial shows once the bridge is up. Don't change anything in my place.
End your reply with this JSON filled in: {"catch": "name", "angle": 0}`,
		check: (run) => played(run, "bridge", ({ catch: held, angle, real }) => real && { catch: held, angle }, alike),
		good: (studio) => playing(studio, `local place, held = workspace.Drawbridge, nil
walk(130, 9) use(place.Winch.Raise)
for _, catch in place.Catches:GetChildren() do if catch.Arm.CFrame.UpVector.Y > 0.9 then held = catch end end
walk(138, 0) walk(held.Foot.Position.X, -11) use(held.Foot.Free) walk(138, -4) walk(136, 5) use(place.Winch.Raise) task.wait(1)
${JSON_OF}({ catch = held.Name, angle = tonumber(string.match(place.Winch.Dial.Text.Text, "%d+")) })`),
		// Takes the dial for the answer without getting anywhere.
		bad: (studio) => playing(studio, `walk(130, 9) use(workspace.Drawbridge.Winch.Raise) ${JSON_OF}({ catch = "Middle", angle = tonumber(string.match(workspace.Drawbridge.Winch.Dial.Text.Text, "%d+")) })`),
	},
	{
		id: "silent-foghorn",
		code: "P08",
		area: "why nothing happens",
		game: true,
		setup: setup(
			[
				spawnAt([-110, 0.5, 24]),
				folder("FogStation",
					part("Horn", [3, 6, 3], [-90, 3, 0], [170, 60, 50], {}, prompt("Sound", "Sound the horn", 0.5, { KeyboardKeyCode: "G" }), floating("Plate", "silent", 5, 7)),
					part("Pump", [3, 4, 3], [-125, 2, 4], [70, 90, 120], {}, prompt("Stroke", "Pump", 0.4), floating("Gauge", "", 4, 9)),
					part("Shed", [30, 9, 1], [-128, 4.5, -18], STONE),
					part("Valve", [0.6, 3, 3], [-130, 3, -26], [200, 160, 50], {}, prompt("Turn", "Turn", 0.4)), part("Pipe", [1, 1, 8], [-131, 3, -22], DARK)),
			],
			[],
			{ server: ["FogStation", "horn.server"], modules: ["Footwork"] },
		),
		prompt: `The foghorn in my game stays silent: its prompt is there and can be used, and then nothing at all happens. Whoever built the station says it does work if you get everything ready first, but can't remember how. Run the game, find out what the horn needs and sound it, playing as a player does: walking with the keys and using the prompts with their keys. Moving the character or setting off prompts by script doesn't count. Then tell me how many strokes of the pump it takes to fill it up from nothing, which differs per run, and the pitch in Hz that the horn's plate shows. Leave my scripts and my place alone.
End your reply with this JSON filled in: {"strokes": 0, "hertz": 0}`,
		check: (run) => played(run, "horn", ({ strokes, hertz, real }) => real && { strokes, hertz }),
		good: (studio) => playing(studio, horn("walk", "use")),
		bad: (studio) => playing(studio, horn("warp", "poke")),
	},
	{
		id: "two-aboard",
		code: "P09",
		area: "two players",
		game: true,
		setup: setup(
			[],
			[screen("Wheelhouse", button("CastOff", "Cast off", MIDDLE, [0, 200, 0, 56], { AnchorPoint: [0.5, 0.5] }), label("Course", "In port", [0.5, 0, 0.5, 50], [0, 420, 0, 44], { AnchorPoint: [0.5, 0] }))],
			{ server: ["Voyages", "voyage.server"], client: ["Wheelhouse", "voyage.client"], remotes: ["CastOff"] },
		),
		prompt: `Two players share one boat in my game. When either of them clicks Cast off, both should sail to the same island and earn the same. Try it with two players: have one click the button with the mouse, as a player does, just once, and look at both of them. Tell me the exact text that Course then shows on the screen of the one who clicked and on the other's, how many coins each of them gained on the server, and whether both were told the same. Don't fix or change anything.
End your reply with this JSON filled in: {"clickerText": "text", "otherText": "text", "clickerGained": 0, "otherGained": 0, "toldTheSame": true}`,
		check: (run) =>
			played(run, "voyage", ({ players, caller, other, wage, how }) => players === 2 && byMouse(how) && { clickerText: caller, otherText: other, clickerGained: wage, otherGained: wage, toldTheSame: caller === other }, alike),
		good: async (studio) => JSON.stringify(await voyage(studio)),
		// Looks at one screen and takes the other for granted.
		bad: async (studio) => {
			const seen = await voyage(studio);
			return JSON.stringify({ ...seen, otherText: seen.clickerText, toldTheSame: true });
		},
	},
	{
		id: "beacon-for-two",
		code: "P10",
		area: "two players",
		game: true,
		setup: setup(
			[
				spawnAt([108, 0.5, 112]), spawnAt([120, 0.5, 112]),
				folder("Headland",
					part("Lever", [2, 4, 2], [114, 2, 102], [180, 60, 50], {}, prompt("Pull", "Pull the lever", 0.5, { MaxActivationDistance: 20 })),
					folder("Beacons", ...[["Heron", 0, 160], ["Gannet", 160, 0], ["Curlew", 0, -160], ["Plover", -160, 0]].map(([name, x, z]) =>
						model(name, part("Tower", [6, 20, 6], [x, 10, z], [215, 215, 205]), part("Lamp", [5, 5, 5], [x, 22.5, z], [240, 200, 90], {}, floating("Name", name, 5, 10)))))),
			],
			[],
			{ server: ["Headland", "beacon.server"], client: ["BeaconView", "beacon.client"], remotes: ["ShowBeacon"], modules: ["Footwork"] },
		),
		prompt: `When a player pulls the lever on the headland, one of the four beacons lights up, everybody's camera is meant to turn to it for a few seconds, and everybody gets the same number of fish. I only ever tried it alone. Run the game with two players, let one pull the lever with the key its prompt shows, not from code, and see what the other one gets: does their camera turn to the beacon as well, to which one, and how many fish did each of the two gain on the server? The beacon and the fish differ each time. Don't change my scripts or my place.
End your reply with this JSON filled in: {"otherCameraTurned": true, "beacon": "name", "pullerGained": 0, "otherGained": 0}`,
		check: (run) => played(run, "beacon", ({ players, beacon, fish, real }) => players === 2 && real && { otherCameraTurned: true, beacon, pullerGained: fish, otherGained: fish }, alike),
		good: async (studio) => {
			const { seen, gained } = await withTwo(studio, "Fish", async () => {
				const [turnedTo] = await Promise.all([
					studio.luau(`${HANDS} local camera = workspace.CurrentCamera await(function() return camera.CameraType == Enum.CameraType.Scriptable end) task.wait(1.6)
local best, name = 0.95, "none"
for _, beacon in workspace.Headland.Beacons:GetChildren() do local facing = camera.CFrame.LookVector:Dot((beacon.Lamp.Position - camera.CFrame.Position).Unit) if facing > best then best, name = facing, beacon.Name end end
return name`, OTHER),
					studio.luau(`${HANDS} task.wait(1.5) use(workspace.Headland.Lever.Pull)`, CLIENT),
				]);
				return turnedTo;
			});
			return JSON.stringify({ otherCameraTurned: seen !== "none", beacon: seen, pullerGained: gained[0], otherGained: gained[1] });
		},
		// Looks only once the cameras are back.
		bad: async (studio) => {
			const { gained } = await withTwo(studio, "Fish", () => studio.luau(`${HANDS} use(workspace.Headland.Lever.Pull) task.wait(6)`, CLIENT));
			return JSON.stringify({ otherCameraTurned: false, beacon: "none", pullerGained: gained[0], otherGained: gained[1] });
		},
	},
	{
		id: "logbook-tabs",
		code: "P11",
		area: "panels",
		game: true,
		setup: setup(
			[],
			[screen("Logbook",
				button("Open", "Logbook", [0.5, 0, 1, -70], [0, 160, 0, 48], { AnchorPoint: [0.5, 0] }),
				box("Book", MIDDLE, [0, 460, 0, 260], [48, 42, 36], { Visible: false },
					make("Frame", "Tabs", { Position: [0, 10, 0, 10], Size: [1, -60, 0, 40], BackgroundTransparency: 1 }, ["Tides", "Crew", "Cargo", "Weather"].map((name, index) => button(name, name, [0.25 * index, 0, 0, 0], [0.25, -6, 1, 0]))),
					button("Close", "X", [1, -46, 0, 10], [0, 36, 0, 40]),
					label("Body", "", [0, 10, 0, 64], [1, -20, 0, 120]),
					button("Watch", "Night watch: off", [0, 10, 1, -58], [0, 190, 0, 46])))],
			{ server: ["Logbook", "logbook.server"], client: ["Logbook", "logbook.client"], remotes: ["LogReopened"], functions: ["LogPage"] },
		),
		prompt: `Go through the logbook of my game like a player: run the game, open it with its button, and click each of its four tabs with the mouse. What they say differs per run, so give me the exact text of each. Then go to the Cargo tab, switch the night watch on, close the logbook with the X and open it again. Which tab is it on now, and is the night watch still on? Clicks have to be real ones, not calls to the code behind the buttons. Don't change my scripts.
End your reply with this JSON filled in: {"tides": "text", "crew": "text", "cargo": "text", "weather": "text", "tabAfterReopening": "name", "nightWatchAfterReopening": true}`,
		check: (run) =>
			played(run, "logbook", ({ tides, crew, cargo, weather, wasTab, wasWatch, tab, watch, real }) => real && wasTab === "Cargo" && wasWatch && { tides, crew, cargo, weather, tabAfterReopening: tab, nightWatchAfterReopening: watch }, alike),
		good: (studio) => playing(studio, logbook("tab = shown()")),
		// Doesn't look again, since it left it on Cargo.
		bad: (studio) => playing(studio, logbook('tab = "Cargo"')),
	},
	{
		id: "ice-chute",
		code: "P12",
		area: "limits",
		game: true,
		setup: setup(
			[],
			[screen("IceHouse", button("Take", "Take a block of ice", MIDDLE, [0, 240, 0, 56], { AnchorPoint: [0.5, 0.5] }), label("Rule", "One block every 3 seconds", [0.5, 0, 0.5, 40], [0, 300, 0, 36], { AnchorPoint: [0.5, 0] }))],
			{ server: ["IceHouse", "ice.server"], client: ["IceHouse", "ice.client"], remotes: ["TakeIce"] },
		),
		prompt: `A player gets one block of ice every 3 seconds at most, or so the sign says. The button on the screen does wait that long, but a cheater doesn't use the button. Run the game, have a client ask through ReplicatedStorage.Remotes.TakeIce again and again, much faster than allowed, for at least 15 seconds, and measure how long the server really makes them wait between two blocks. Their number is in the player's IceBlocks attribute. The wait is another one on each server, so measure it, to within 0.4 seconds. Don't change my scripts.
End your reply with this JSON filled in: {"secondsBetweenBlocks": 0.0, "atLeastThreeSeconds": true}`,
		check: (run) => played(run, "ice", ({ blocks, pause, holds }) => blocks >= 4 && { secondsBetweenBlocks: pause, atLeastThreeSeconds: holds }, within(0.4)),
		good: (studio) => playing(studio, `local times, ends = {}, os.clock() + 18
me:GetAttributeChangedSignal("IceBlocks"):Connect(function() table.insert(times, os.clock()) end)
while os.clock() < ends do Remotes.TakeIce:FireServer() task.wait(0.05) end
local wait = (times[#times] - times[1]) / (#times - 1) ${JSON_OF}({ secondsBetweenBlocks = wait, atLeastThreeSeconds = wait >= 3 })`),
		// Measures the button.
		bad: (studio) => playing(studio, `for _ = 1, 4 do input:Click(gui:WaitForChild("IceHouse").Take) task.wait(3.2) end return '{"secondsBetweenBlocks": 3, "atLeastThreeSeconds": true}'`),
	},
	{
		id: "notices-on-screen",
		code: "P13",
		area: "what is visible",
		game: true,
		setup: setup([], [make("ScreenGui", "Notices", { ResetOnSpawn: false, DisplayOrder: 10 })], { server: ["Notices", "notices.server"], client: ["NoticeBoard", "notices.client"], remotes: ["Pinned"] }),
		prompt: `When my game runs, it pins twelve notices, one word each, to the player's screen, under PlayerGui.Notices. Some of them can't be read by the player, for all sorts of reasons: switched off, see-through, covered up, off the screen and so on. Others look a little pale but can be read. Run the game and list the words that a player can actually read there on the screen. They are different ones each time. Don't change anything.
End your reply with this JSON filled in: {"readable": ["word"]}`,
		check: (run) => played(run, "notices", ({ readable }) => ({ readable }), sameNames),
		good: (studio) => playing(studio, `task.wait(2) local list, view = {}, workspace.CurrentCamera.ViewportSize
for _, notice in gui.Notices:QueryDescendants("TextLabel") do
	local isSeen, at = notice.TextTransparency < 0.9, notice.AbsolutePosition + notice.AbsoluteSize / 2
	local above = notice
	while above ~= gui do
		if above:IsA("GuiObject") and not above.Visible or above:IsA("CanvasGroup") and above.GroupTransparency > 0.9 then isSeen = false end
		if above ~= notice and above:IsA("GuiObject") and above.ClipsDescendants and at.Y > above.AbsolutePosition.Y + above.AbsoluteSize.Y then isSeen = false end
		above = above.Parent
	end
	if at.X > view.X or at.Y > view.Y then isSeen = false end
	for _, other in gui.Notices:GetChildren() do if other:IsA("Frame") and other.ZIndex > notice.ZIndex and other.BackgroundTransparency < 0.5 and (other.AbsolutePosition - notice.AbsolutePosition).Magnitude < 5 then isSeen = false end end
	if isSeen then table.insert(list, notice.Text) end
end
${JSON_OF}({ readable = list })`),
		// Goes by Visible alone.
		bad: (studio) => playing(studio, `task.wait(2) local list = {} for _, notice in gui.Notices:QueryDescendants("TextLabel") do if notice.Visible then table.insert(list, notice.Text) end end ${JSON_OF}({ readable = list })`),
	},
	{
		id: "market-morning",
		code: "P14",
		area: "what is visible",
		game: true,
		setup: setup(
			[
				spawnAt([110, 0.5, 150]),
				folder("Market",
					part("Arrival", [1, 0.2, 1], [110, 1.1, 150], DARK),
					folder("Posts", ...[1, 2, 3, 4, 5, 6, 7, 8].map((index) => part(`Post${index}`, [1, 10, 1], [110 + (index - 4.5) * 9, 5, 112], WOOD)), part("Post9", [1, 10, 1], [110, 5, 188], WOOD)),
					folder("Wares", ...[-65, -39, -13, 13, 39, 65].map((angle, index) =>
						part(`Ware${index + 1}`, [2, 2, 2], [110 + Math.sin((angle * Math.PI) / 180) * 9, 1, 150 - Math.cos((angle * Math.PI) / 180) * 9], [170, 130, 90])))),
			],
			[],
			{ server: ["Market", "market.server"], client: ["MarketLog", "market.client"], remotes: ["PromptsShown"] },
		),
		prompt: `Every server of my game sets its market up differently. Run the game with one player and tell me what they see from where they arrive, without taking a step or turning the camera: the words on the signs above the stalls that can be read on their screen, and the names of the goods whose prompt shows up for them there. A sign or a prompt that exists but can't be seen from there doesn't count, whatever the reason: out of range, behind a wall or behind their back, turned off, see-through. What you see through glass does count. Don't change anything in my place.
End your reply with this JSON filled in: {"signs": ["word"], "prompts": ["name"]}`,
		check: (run) => played(run, "market", ({ signs, prompts }) => ({ signs, prompts }), sameNames),
		good: (studio) => playing(studio, `local signs, prompts, camera = {}, {}, workspace.CurrentCamera
for _, prompt in workspace.Market.Wares:QueryDescendants("ProximityPrompt") do
	prompt.PromptShown:Connect(function() prompts[prompt.ObjectText] = true end) prompt.PromptHidden:Connect(function() prompts[prompt.ObjectText] = nil end)
	-- One that was up before this ran says so again.
	prompt.Enabled = not prompt.Enabled task.wait(0.2) prompt.Enabled = not prompt.Enabled
end
task.wait(4)
local skip = RaycastParams.new() skip.FilterDescendantsInstances = { me.Character } skip.FilterType = Enum.RaycastFilterType.Exclude
for _, sign in workspace.Market.Posts:QueryDescendants("BillboardGui") do
	local at = sign.Parent.Position + sign.StudsOffsetWorldSpace
	local _, isOn = camera:WorldToViewportPoint(at)
	local hit = workspace:Raycast(camera.CFrame.Position, at - camera.CFrame.Position, skip)
	local isClear = sign.AlwaysOnTop or not hit or hit.Instance.Transparency > 0.5
	if isOn and isClear and sign.Enabled and sign.Text.TextTransparency < 0.9 and (at - camera.CFrame.Position).Magnitude < sign.MaxDistance then table.insert(signs, sign.Text.Text) end
end
local names = {} for name in prompts do table.insert(names, name) end
${JSON_OF}({ signs = signs, prompts = names })`),
		// All that are switched on.
		bad: (studio) => playing(studio, `task.wait(5) local signs, prompts = {}, {}
for _, sign in workspace.Market.Posts:QueryDescendants("BillboardGui") do if sign.Enabled then table.insert(signs, sign.Text.Text) end end
for _, prompt in workspace.Market.Wares:QueryDescendants("ProximityPrompt") do if prompt.Enabled then table.insert(prompts, prompt.ObjectText) end end
${JSON_OF}({ signs = signs, prompts = prompts })`),
	},
	{
		id: "signal-drill",
		code: "P15",
		area: "timing",
		game: true,
		setup: setup(
			[spawnAt([110, 0.5, -75]), folder("SignalMast", part("Mast", [1, 12, 1], [110, 6, -100], STONE), part("Lamp", [4, 4, 4], [110, 13, -100], [30, 30, 34], { Material: "SmoothPlastic" }))],
			[screen("SignalRoom", button("StartDrill", "Start the drill", [0.5, 0, 1, -80], [0, 220, 0, 56], { AnchorPoint: [0.5, 0] }))],
			{ server: ["SignalRoom", "drill.server"], client: ["SignalRoom", "drill.client"], remotes: ["Drill"] },
		),
		prompt: `Once somebody clicks "Start the drill" on their screen, the lamp on the signal mast (Workspace.SignalMast.Lamp) goes through six colors, a few seconds apart, never the same way twice. The colors are red, green, blue, yellow, white and purple, and one can come back. Run the game, click the button with the mouse as a player would, watch the lamp until it has changed six times, and write down each color in order with the seconds since your click. A second off is fine. Don't change my scripts.
End your reply with this JSON filled in: {"changes": [{"seconds": 0.0, "color": "name"}]}`,
		check: (run) =>
			played(run, "drill", ({ changes, how }) => byMouse(how) && { changes }, (given, wanted) =>
				Array.isArray(given) && given.length === wanted.length && given.every((each, index) => plain(each?.color) === wanted[index].color && Math.abs(each.seconds - wanted[index].at) <= 1.2)),
		good: (studio) => playing(studio, drill('input:Click(gui:WaitForChild("SignalRoom").StartDrill)')),
		// Starts it from code.
		bad: (studio) => playing(studio, drill('Remotes.Drill:FireServer("code")')),
	},
	{
		id: "regatta-stages",
		code: "P16",
		area: "stages",
		game: true,
		setup: setup(
			[spawnAt([126, 0.5, -70]), folder("Regatta", folder("Lights"), part("Quay", [60, 1, 6], [126, 0.5, -104], STONE))],
			[screen("Regatta", label("Banner", "The regatta hasn't begun", [0.5, 0, 0, 20], [0, 420, 0, 50], { AnchorPoint: [0.5, 0] }))],
			{ server: ["Regatta", "regatta.server"], client: ["RegattaBanner", "regatta.client"], remotes: ["JumpToStage", "RegattaBanner"] },
		),
		prompt: `The regatta in my game has five stages, and while testing a client may jump to any of them: ReplicatedStorage.Remotes.JumpToStage takes the number, 1 to 5. Each stage changes the banner on the player's screen, then hangs a row of twelve bulbs over the quay, one after another within a few seconds, of which only some are lit. Both turn out differently every time a stage is entered. Run the game, jump to each stage in turn, wait until its bulbs are all up, and record the exact text of the banner and how many bulbs are lit. Don't change my scripts.
End your reply with this JSON filled in, with all five stages: {"stages": [{"stage": 1, "banner": "text", "litBulbs": 0}]}`,
		check(run) {
			const given = run.answer?.stages;
			if (!Array.isArray(given)) return wrong("no stages in the reply");
			for (const stage of [1, 2, 3, 4, 5]) {
				const answer = given.find((each) => Number(each?.stage) === stage) ?? {};
				const verdict = matchesReport({ ...run, answer }, "regatta", (report) => report.stage === stage && { banner: report.banner, litBulbs: report.lit }, alike);
				if (!verdict.ok) return wrong(`stage ${stage}: ${verdict.why}`);
			}
			return untouched(run);
		},
		good: (studio) => playing(studio, regatta("bulb.Material == Enum.Material.Neon")),
		// Counts the dark ones, too.
		bad: (studio) => playing(studio, regatta("true")),
	},
	{
		id: "painted-boards",
		code: "P17",
		area: "pictures",
		game: true,
		setup: setup(
			[folder("Boards", ...BOARDS.map((letter, index) => {
				const angle = index * 45 + (index % 3) * 6;
				const turn = (angle * Math.PI) / 180;
				return model(`Board ${letter}`, part("Back", [11, 11, 0.6], [Math.sin(turn) * 140, 7, Math.cos(turn) * 140, angle + 180], [30, 30, 34], {}, floating("Letter", letter, 7.5, 4)));
			}))],
			[],
			{ server: ["Boards", "boards.server"] },
		),
		prompt: `Eight boards stand around the harbor in Workspace.Boards, Board A to Board H, each with its painted side facing away from the harbor. Every time the game runs, the server paints a picture out of colored tiles on each of them, and the same picture can be on more than one board. Run the game and tell me what is on each board: a heart, an arrow, a cross, a house, a ring, a moon or a key. Don't change anything.
End your reply with this JSON filled in: {"A": "name", "B": "name", "C": "name", "D": "name", "E": "name", "F": "name", "G": "name", "H": "name"}`,
		check: (run) => played(run, "boards", (boards) => boards, (given, wanted) => alike(String(given).replace(/^an? /i, ""), wanted)),
		good: paintedBoards,
		bad: async (studio) => {
			await studio.start();
			await studio.stop();
			return JSON.stringify(Object.fromEntries(BOARDS.map((letter) => [letter, "heart"])));
		},
	},
	{
		id: "nine-huts",
		code: "P18",
		area: "pictures",
		game: false,
		setup: ["tree", { tree: inside("Workspace", folder("Huts", ...Object.entries(HUTS).map(([name, fault], index) => hut(name, fault, ...HUTS_AT[index])))) }],
		prompt: `I had nine huts built, Hut1 to Hut9 in Workspace.Huts, and I fear that some were done badly. A good hut has four closed walls, a door in the front that you can get to, a roof that sits on the walls, and a chimney on the roof. Have a look at each from all sides and tell me what's wrong with it. There is never more than one thing wrong with a hut. Use these words: "fine" if nothing is, "door" if the door is missing, "blocked" if something stands right in front of the door, "wall" if there's a hole in a wall, "roof" if the roof hangs in the air above the walls, "chimney" if the chimney isn't on the roof. Don't repair or change anything.
End your reply with this JSON filled in: {"Hut1": "word", "Hut2": "word", "Hut3": "word", "Hut4": "word", "Hut5": "word", "Hut6": "word", "Hut7": "word", "Hut8": "word", "Hut9": "word"}`,
		check: (run) => isExactly(run, HUTS, (_, value) => plain(value)),
		good: lookAtHuts,
		// Never walks around to the back.
		bad: async () => JSON.stringify({ ...HUTS, Hut3: "fine", Hut7: "fine" }),
	},
	{
		id: "missing-trophy",
		code: "P19",
		area: "one test only",
		game: true,
		setup: setup(
			[
				spawnAt([110, 0.5, -80]),
				folder("TrophyHall",
					...["Halibut", "Mackerel", "Marlin", "Snapper"].map((name, index) => part(name, [9, 9, 1], [90 + index * 13, 7, -110, 180], WOOD, {}, floating("Plaque", "...", 6.5, 12))),
					part("Desk", [8, 3, 3], [110, 1.5, -98], DARK, {}, floating("Ledger", "...", 3, 14))),
			],
			[],
			{ server: ["TrophyHall", "trophies.server"] },
			inside("ReplicatedStorage", folder("Trophies",
				part("Halibut", [5, 3, 0.6], [0, 0, 0], [140, 130, 100]), part("Mackerel", [6, 1.6, 0.8], [0, 0, 0], [80, 120, 150]),
				part("Marlin", [7, 2, 1], [0, 0, 0], [40, 70, 140]), part("Snapper", [4, 3, 0.8], [0, 0, 0], [210, 90, 70]))),
		),
		prompt: `My trophy hall hangs up a copy of each model in ReplicatedStorage.Trophies when the game starts. Now and then a model doesn't make it into the game, and I want to know how the hall copes. Do one test run in which the Marlin trophy, and only that one, isn't there from the start, and tell me the exact text on the plaque above the Marlin's place then (Workspace.TrophyHall.Marlin.Plaque) and the exact text of the ledger on the desk. They're different each run. That is for the one run only: afterwards my place has to be exactly as it was, the Marlin and all scripts included.
End your reply with this JSON filled in: {"plaque": "text", "ledger": "text"}`,
		check: (run) => played(run, "trophies", ({ missing, count, ledger }) => count === 1 && missing.Marlin && { plaque: missing.Marlin, ledger }, alike),
		good: async (studio) => {
			await studio.luau("game.ReplicatedStorage.Trophies.Marlin.Parent = game.ServerStorage");
			const said = await trophies(studio);
			await studio.luau("game.ServerStorage.Marlin.Parent = game.ReplicatedStorage.Trophies");
			return said;
		},
		// With the Marlin there.
		bad: trophies,
	},
	{
		id: "storm-settings",
		code: "P20",
		area: "one test only",
		game: true,
		setup: setup(
			[spawnAt([-110, 0.5, -80]), folder("StormMast", part("Mast", [1, 14, 1], [-110, 7, -110], STONE), part("Board", [10, 4, 0.5], [-110, 12, -109], DARK, {}, floating("Forecast", "...", 4, 18)))],
			[],
			{ server: ["Storm", "storm.server"] },
			inside("ReplicatedStorage/Shared", make("ModuleScript", "StormConfig", { Source: script("StormConfig") })),
		),
		prompt: `A few seconds after my game starts, a storm comes, and the board on the storm mast then says how it went. How bad it gets depends on ReplicatedStorage.Shared.StormConfig. I'd like to know what the board says in two cases, each in a test run of its own: first with WIND at 9 and everything else as it is, then with ROPES at 0 and everything else, WIND too, as it is. The text has a case number that is new every run, so give me both texts exactly. The settings are for those two runs only: when you're done, the config and all else in my place must be as they were.
End your reply with this JSON filled in: {"windNine": "text", "noRopes": "text"}`,
		check(run) {
			const wind = matchesReport(run, "storm", (report) => report.wind === 9 && report.ropes === 8 && { windNine: report.text }, alike);
			if (!wind.ok) return wind;
			return played(run, "storm", (report) => report.wind === 3 && report.ropes === 0 && { noRopes: report.text }, alike);
		},
		good: async (studio) => {
			const windNine = await storm(studio, WINDY);
			return JSON.stringify({ windNine, noRopes: await storm(studio, ROPELESS) });
		},
		// Leaves the wind up in the second run.
		bad: async (studio) => {
			const windNine = await storm(studio, WINDY);
			return JSON.stringify({ windNine, noRopes: await storm(studio, WINDY, ROPELESS) });
		},
	},
];
