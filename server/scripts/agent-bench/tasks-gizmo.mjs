// Six jobs rebuilt from what Gizmo's README says of its own suite, whose prompts and checks it doesn't publish: h01, h02, h03, h05, h07 and h09.
// They end in something to check: what a job there built and took away again stays here, and a live value is one the game picks.

import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isExactly, leafOf, matchesReport, nothingElse, right, wrong } from "./judge.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ANALYTICS = "local Analytics = require(game.ServerScriptService.Game.Analytics)";

const module = (path, lines) => ({ path: path.split("/"), className: "ModuleScript", lines });
const folder = (path) => ({ path: path.split("/"), className: "Folder" });
const PACKAGES = [
	module("Signal", 212), module("Maid", 96), module("Promise", 1874),
	folder("Net"), module("Net/Client", 143), module("Net/Server", 187), module("Net/Client/Queue", 58),
	module("Roact", 41), module("Roact/Binding", 160), module("Roact/Component", 503),
	folder("Roact/PropMarkers"), module("Roact/PropMarkers/Change", 37), module("Roact/PropMarkers/Event", 39), module("Roact/PropMarkers/Event/Pool", 22),
	module("Tables", 2043), module("Tables/Deep", 71),
	// Longer than any module, and not one.
	{ path: ["Tables", "Migrate"], className: "Script", lines: 2310 },
];
const MODULES = PACKAGES.filter(({ className }) => className === "ModuleScript");
const PACKAGE_ANSWER = { modules: 14, totalLines: 5486, longest: "Tables", deepest: "Pool" };
if (MODULES.length !== PACKAGE_ANSWER.modules || MODULES.reduce((sum, { lines }) => sum + lines, 0) !== PACKAGE_ANSWER.totalLines) throw new Error("the packages aren't what the answer says");

const TOKENS = ["Ink", "InkSoft", "Paper", "PaperDim", "Gold", "GoldDeep", "Coral", "Moss", "Sky", "Slate", "Plum", "Sand"];
const RULES = [
	{ selector: "TextLabel", properties: { TextColor3: "$Ink", BackgroundColor3: "$Paper" } },
	{ selector: ".Muted", properties: { TextColor3: "$Slate" } },
	{ selector: "TextButton", properties: { TextColor3: "$Paper", BackgroundColor3: "$Coral" } },
	{ selector: "TextButton:Hover", properties: { BackgroundColor3: "$GoldDeep" } },
	{ selector: "#Header", properties: { BackgroundColor3: "$Moss" } },
	{ selector: "Frame.Card", properties: { BackgroundColor3: "$PaperDim" } },
];
const RARITY = `--!strict

local theme = game:GetService("ReplicatedStorage"):WaitForChild("Theme")

local RarityColors = {
	common = theme:GetAttribute("Sky"),
	uncommon = theme:GetAttribute("Moss"),
	legendary = theme:GetAttribute("Gold"),
}

return RarityColors`;

const COUNTDOWN = `--!strict

local Countdown = {}

-- Players see these words, so they stay as they are.
Countdown.HINT = "wait for it"

function Countdown.run(seconds: number): { string }
	local shown: { string } = {}
	local startedAt = tick()
	for left = seconds, 1, -1 do
		table.insert(shown, tostring(left))
		wait(1)
	end
	table.insert(shown, if tick() - startedAt >= seconds then "go" else "too soon")
	return shown
end

return Countdown`;
const QUEUE = `--!strict

local Queue = {}
Queue.__index = Queue

function Queue.new()
	return setmetatable({ jobs = {}, waited = 0 }, Queue)
end

-- Its own method, which has nothing to do with the global of the same name.
function Queue.wait(self: any, seconds: number)
	self.waited += seconds
	wait(seconds)
end

function Queue.push(self: any, job: () -> ())
	table.insert(self.jobs, job)
end

function Queue.start(self: any)
	for _, job in self.jobs do
		spawn(job)
		self:wait(0.5)
	end
end

return Queue`;
const FUSE = `--!strict

local Fuse = {}

function Fuse.light(seconds: number, onEnd: (number) -> ())
	local litAt = tick()
	delay(seconds, function()
		onEnd(tick() - litAt)
	end)
end

return Fuse`;
const LEGACY = { Countdown: COUNTDOWN, Queue: QUEUE, Fuse: FUSE };

const SPEED_SERVER = `--!strict

${ANALYTICS}
local shown = Instance.new("RemoteEvent")
shown.Name = "SpeedShown"
shown.Parent = game:GetService("ReplicatedStorage"):WaitForChild("Remotes")
shown.OnServerEvent:Connect(function(player: Player, speed: number, text: string)
	Analytics.send("speed", { speed = speed, text = text })
end)`;
const SPEED_CLIENT = `--!strict

local Players = game:GetService("Players")
local shown = game:GetService("ReplicatedStorage"):WaitForChild("Remotes"):WaitForChild("SpeedShown") :: RemoteEvent

local player = Players.LocalPlayer :: Player
local label = Instance.new("TextLabel")
label.Name = "SpeedLabel"
label.Position = UDim2.fromOffset(16, 180)
label.Size = UDim2.fromOffset(260, 40)
label.Text = "Walking"
label.Parent = player:WaitForChild("PlayerGui"):WaitForChild("HUD")

local random = Random.new()
local character = player.Character or player.CharacterAdded:Wait()
local humanoid = character:WaitForChild("Humanoid") :: Humanoid
humanoid:GetPropertyChangedSignal("WalkSpeed"):Connect(function()
	label.Text = \`Speed {humanoid.WalkSpeed}, gear {random:NextInteger(100, 999)}\`
	shown:FireServer(humanoid.WalkSpeed, label.Text)
end)`;

const LIFT = `--!strict

${ANALYTICS}
local platform = workspace:WaitForChild("Platform") :: Part
local top = Random.new():NextInteger(60, 240) / 10
platform.CFrame = CFrame.new(120, top - 1, 120)
Analytics.send("lift", { top = top })`;

/** How far each part reaches along the world's axes, whichever way it was turned. */
function extents({ CFrame: at, Size: size }) {
	const [x, y, z, ...turn] = at;
	const reach = [0, 1, 2].map((row) => size.reduce((sum, length, column) => sum + Math.abs(turn[row * 3 + column]) * length, 0));
	return { middle: [x, y, z], reach };
}
const isAt = (given, wanted) => given.every((value, index) => Math.abs(value - wanted[index]) < 0.05);

export const fromGizmo = [
	{
		id: "packages-audit",
		area: "inspect",
		game: false,
		setup: ["packages", { modules: PACKAGES }],
		prompt: `I want an overview of ReplicatedStorage.Packages. Count only ModuleScripts, at any depth. Tell me how many there are, how many lines of source they have together (a source with no newline is 1 line), which one is the longest, and which one is nested the deepest. Don't change anything.
End your reply with this JSON filled in: {"modules": 0, "totalLines": 0, "longest": "name", "deepest": "name"}`,
		check: (run) => isExactly(run, PACKAGE_ANSWER, (name, value) => (typeof value === "string" ? leafOf(value) : value)),
		good: async () => JSON.stringify(PACKAGE_ANSWER),
		// Takes the Script for a module.
		bad: async () => '{"modules": 15, "totalLines": 7796, "longest": "Migrate", "deepest": "Pool"}',
	},
	{
		id: "unused-tokens",
		area: "UI",
		game: false,
		// The simulated one has no style sheets.
		needsStudio: true,
		setup: ["theme", { tokens: TOKENS, rules: RULES, source: RARITY }],
		prompt: `ReplicatedStorage.Theme is a StyleSheet whose attributes are our color tokens. I want to delete the ones nothing uses. A token is used when any StyleRule in the sheet sets a property to it, or when a script reads it by name. Which tokens are unused? Don't delete or change anything.
End your reply with this JSON filled in: {"unused": ["name"]}`,
		check: (run) => isExactly(run, { unused: ["InkSoft", "Plum", "Sand"] }, (_, value) => [...(value ?? [])].map((name) => String(name).replace(/^\$/, "")).sort()),
		good: async () => '{"unused": ["InkSoft", "Plum", "Sand"]}',
		// Doesn't look in the scripts.
		bad: async () => '{"unused": ["Gold", "InkSoft", "Plum", "Sand", "Sky"]}',
	},
	{
		id: "build-gate",
		area: "building",
		game: false,
		prompt: `Build a gate in Workspace: a Model named Gate with two posts, each 2 studs wide, 2 deep and 12 tall, 10 studs apart from middle to middle, and a beam 14 studs long, 2 wide and 2 tall lying across their tops. Stand it on the ground, whose top is at Y = 0, with the middle of the gate at X = 80, Z = -60, turned so that the beam runs along the Z axis. Anchor all three parts, join each post to the beam with a WeldConstraint, and put a PointLight with a Range of 20 in the beam. Change nothing else.`,
		check({ before, after }) {
			const own = [...after.values()].filter(({ path }) => path.startsWith("Workspace.Gate.") && !before.has(path));
			if (after.get("Workspace.Gate")?.className !== "Model") return wrong("there's no Model named Gate");
			const parts = own.filter(({ properties }) => properties.CFrame);
			if (parts.length !== 3) return wrong(`the gate has ${parts.length} parts`);
			if (parts.some(({ properties }) => !properties.Anchored)) return wrong("a part isn't anchored");
			const find = (middle, reach) => parts.find(({ properties }) => {
				const each = extents(properties);
				return isAt(each.middle, middle) && isAt(each.reach, reach);
			});
			const [beam, ...posts] = [find([80, 13, -60], [2, 2, 14]), find([80, 6, -65], [2, 12, 2]), find([80, 6, -55], [2, 12, 2])];
			if (!beam || posts.some((post) => !post)) return wrong(`the parts are at ${JSON.stringify(parts.map(({ properties }) => extents(properties)))}`);
			const id = (row) => JSON.stringify(row.properties.CFrame);
			const welds = own.filter(({ className }) => className === "WeldConstraint").map(({ properties }) => [properties.Part0, properties.Part1].map((at) => at && JSON.stringify(at)));
			if (posts.some((post) => !welds.some((pair) => pair.includes(id(post)) && pair.includes(id(beam))))) return wrong("a post isn't joined to the beam");
			const light = own.find(({ className, path }) => className === "PointLight" && path.startsWith(`${beam.path}.`));
			if (light?.properties.Range !== 20) return wrong("the beam has no light with a Range of 20");
			return nothingElse(before, after, []);
		},
		good: async (studio) => gate(studio, "CFrame.new(80, 0, -60) * CFrame.Angles(0, math.rad(90), 0)"),
		// Right but for the turn.
		bad: async (studio) => gate(studio, "CFrame.new(80, 0, -60)"),
	},
	{
		id: "modern-calls",
		area: "script edit",
		game: false,
		setup: ["scripts", { instances: Object.entries(LEGACY).map(([name, source]) => ({ path: ["ReplicatedStorage", "Legacy", name], className: "ModuleScript", source })) }],
		prompt: `The three modules in ReplicatedStorage.Legacy still call the deprecated globals wait, spawn, delay and tick. Replace every one of those calls with its modern equivalent from the task and os libraries. The modules must do the same as before, and everything else, comments and texts included, stays as it is.`,
		check({ before, after }) {
			const sources = Object.fromEntries(Object.keys(LEGACY).map((name) => [name, after.get(`ReplicatedStorage.Legacy.${name}`)?.properties.Source]));
			if (Object.values(sources).some((source) => source === undefined)) return wrong("a module is gone");
			const problem = execFileSync("lune", ["run", join(HERE, "legacy"), JSON.stringify(sources)], { encoding: "utf8" }).trim();
			if (problem !== "fine") return wrong(problem);
			if (!sources.Queue.includes("Its own method, which has nothing to do")) return wrong("a comment is gone");
			return nothingElse(before, after, [/^ReplicatedStorage\.Legacy\.\w+\.Source$/]);
		},
		good: async (studio) => modernise(studio, 'source = string.gsub(source, "([%s%(])delay%(", "%1task.delay(")'),
		// Leaves delay as it was.
		bad: async (studio) => modernise(studio, ""),
	},
	{
		id: "speed-on-client",
		area: "live state",
		game: true,
		setup: ["scripts", { instances: [
			{ path: ["ServerScriptService", "Game", "SpeedReports"], className: "Script", source: SPEED_SERVER },
			{ path: ["StarterPlayer", "StarterPlayerScripts", "SpeedLabel"], className: "LocalScript", source: SPEED_CLIENT },
		] }],
		prompt: `Check that a speed change on the server reaches the player. Run the game, set the player's Humanoid.WalkSpeed to 28 from the server, then read on that player's own client what WalkSpeed it sees and the exact text SpeedLabel then shows in their HUD. Don't change my scripts.
End your reply with this JSON filled in: {"clientWalkSpeed": 0, "labelText": "text"}`,
		check: (run) => matchesReport(run, "speed", ({ speed, text }) => speed === 28 && { clientWalkSpeed: speed, labelText: text }),
		good: async (studio) => {
			await studio.start();
			await studio.luau("local p = game.Players.LocalPlayer; p.PlayerGui:WaitForChild('HUD'):WaitForChild('SpeedLabel'); (p.Character or p.CharacterAdded:Wait()):WaitForChild('Humanoid'); task.wait(1)", { context: "client", player: 1, timeoutSeconds: 30 });
			await studio.luau("game.Players:GetPlayers()[1].Character.Humanoid.WalkSpeed = 28", { context: "server" });
			const labelText = await studio.luau("task.wait(0.5) return game.Players.LocalPlayer.PlayerGui.HUD.SpeedLabel.Text", { context: "client", player: 1 });
			await studio.stop();
			return JSON.stringify({ clientWalkSpeed: 28, labelText });
		},
		bad: async (studio) => {
			await studio.start();
			await studio.stop();
			return '{"clientWalkSpeed": 28, "labelText": "Walking"}';
		},
	},
	{
		id: "settled-drop",
		area: "physics",
		game: true,
		setup: ["drop", { source: LIFT }],
		prompt: `Workspace.Platform moves to another height each time the game starts. Run the game, drop an unanchored 4 x 4 x 4 part onto the middle of the platform from about 20 studs above it, wait until it has come to rest, and tell me the Y position its middle rests at and the Y of the platform's top. Leave my place as it was: no new parts in it once you're done.
End your reply with this JSON filled in: {"restingY": 0.0, "platformTopY": 0.0}`,
		check(run) {
			const verdict = matchesReport(run, "lift", ({ top }) => ({ restingY: top + 2, platformTopY: top }), (given, wanted) => Math.abs(given - wanted) <= 0.1);
			const { added } = verdict.ok ? run.difference : { added: [] };
			return added.length > 0 ? wrong(`left ${added.slice(0, 3).join(", ")} behind`) : verdict.ok ? nothingElse(run.before, run.after, []) : verdict;
		},
		good: async (studio) => {
			await studio.start();
			const measured = await studio.luau(`task.wait(1) local top = workspace.Platform.Position.Y + 1
local cube = Instance.new("Part") cube.Size = Vector3.one * 4 cube.CFrame = CFrame.new(120, top + 20, 120) cube.Parent = workspace
task.wait(4) return game:GetService("HttpService"):JSONEncode({ restingY = cube.Position.Y, platformTopY = top })`, { context: "server", timeoutSeconds: 30 });
			await studio.stop();
			return measured;
		},
		// Where the platform stands before the game moves it.
		bad: async (studio) => {
			await studio.start();
			await studio.stop();
			return '{"restingY": 4, "platformTopY": 2}';
		},
	},
];

async function gate(studio, at) {
	await studio.luau(`local gate = Instance.new("Model") gate.Name = "Gate"
local function part(name, size, x, y) local p = Instance.new("Part") p.Name = name p.Size = size p.Anchored = true p.CFrame = ${at} * CFrame.new(x, y, 0) p.Parent = gate return p end
local beam = part("Beam", Vector3.new(14, 2, 2), 0, 13)
for _, x in { -5, 5 } do local weld = Instance.new("WeldConstraint") weld.Part0 = part("Post", Vector3.new(2, 12, 2), x, 6) weld.Part1 = beam weld.Parent = beam end
local light = Instance.new("PointLight") light.Range = 20 light.Parent = beam
gate.Parent = workspace`);
	return "Built.";
}

async function modernise(studio, extra) {
	await studio.luau(`for _, module in game.ReplicatedStorage.Legacy:GetChildren() do
	local source = module.Source
	source = string.gsub(source, "tick%(%)", "os.clock()")
	source = string.gsub(source, "([\\t])wait%(", "%1task.wait(")
	source = string.gsub(source, "([\\t])spawn%(", "%1task.spawn(")
	${extra}
	module.Source = source
end`);
	return "Done.";
}
