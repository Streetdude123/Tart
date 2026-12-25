// Six jobs around what Roblox's own server and Chrrxs' say they are good at: reading the output, clicking, pictures, changes across many scripts,
// watching live code, and a plain question that one small call answers.

import { isExactly, leafOf, matchesReport, nothingElse, wrong } from "./judge.mjs";

const ANALYTICS = "local Analytics = require(game.ServerScriptService.Game.Analytics)";

const STOCKROOM = `--!strict

${ANALYTICS}

local Stockroom = {}

local CRATES = { bait = 12, rope = 4 }

function Stockroom.unpack(batch: number)
	print(\`unpacking batch {batch % 10}\`)
	Analytics.send("fault", { batch = batch })
	local lastDigit = batch % 10
	if lastDigit < 10 then
		error(\`batch {batch} has no crate for nets\`)
	end
	return CRATES.bait
end

return Stockroom`;
const STOCKROOM_LINE = STOCKROOM.split("\n").findIndex((line) => line.includes("error(")) + 1;
const RESTOCK = `--!strict

local Stockroom = require(script.Parent.Stockroom)

warn("restocking is slow on Sundays")
Stockroom.unpack(Random.new():NextInteger(1000, 9999))
print("restocked")`;

const KIOSK_SERVER = `--!strict

${ANALYTICS}
local placeOrder = game:GetService("ReplicatedStorage"):WaitForChild("Remotes"):WaitForChild("PlaceOrder") :: RemoteEvent
local random = Random.new()

placeOrder.OnServerEvent:Connect(function(player: Player, how: unknown)
	local order = random:NextInteger(1000, 9999)
	placeOrder:FireClient(player, order)
	Analytics.send("order", { order = order, how = how })
end)`;
const KIOSK_CLIENT = `--!strict

local player = game:GetService("Players").LocalPlayer :: Player
local placeOrder = game:GetService("ReplicatedStorage"):WaitForChild("Remotes"):WaitForChild("PlaceOrder") :: RemoteEvent
local kiosk = player:WaitForChild("PlayerGui"):WaitForChild("Kiosk")
local button = kiosk:WaitForChild("Order") :: TextButton
local status = kiosk:WaitForChild("Status") :: TextLabel

button.Activated:Connect(function(input: InputObject?)
	placeOrder:FireServer(if input then input.UserInputType.Name else "code")
end)
placeOrder.OnClientEvent:Connect(function(order: number)
	status.Text = \`Order {order} is on its way\`
end)`;

const PAYROLL = `--!strict

local Payroll = {}

local paid = 0

function Payroll.pay(crew: string, amount: number)
	if #crew > 0 then
		paid += amount
	end
end

return Payroll`;
const PAYDAY = `--!strict

${ANALYTICS}
local Payroll = require(script.Parent.Payroll)

local random = Random.new()
local amounts = { Deckhands = random:NextInteger(100, 999), Netters = random:NextInteger(100, 999) }
Analytics.send("payday", amounts)
while true do
	for crew, amount in amounts do
		Payroll.pay(crew, amount)
	end
	task.wait(0.5)
end`;

// @@ stands where the function's own name does, so nothing else is taken for it.
const CATCHES = {
	Catching: `--!strict

local Catching = {}

-- catchFish is called once a cast.
function Catching.@@(species: string, weight: number): string
	return \`{species} of {weight} kg\`
end

function Catching.catchFishery(name: string): string
	return \`the {name} fishery\`
end

function Catching.catchMany(species: string, weights: { number }): { string }
	local all = {}
	for _, weight in weights do
		table.insert(all, Catching.@@(species, weight))
	end
	return all
end

return Catching`,
	Rod: `--!strict

local Catching = require(script.Parent.Catching)

local Rod = {}

function Rod.reel(species: string): string
	return Catching.@@(species, 2)
end

return Rod`,
	Net: `--!strict

local Catching = require(script.Parent.Catching)
local @@ = Catching.@@

local Net = {}

function Net.haul(species: string): { string }
	return { @@(species, 1), @@(species, 3), Catching.catchFishery("herring") }
end

return Net`,
	Quests: `--!strict

local Catching = require(script.Parent.Catching)

-- The id is saved in every player's data.
local FIRST_QUEST = { id = "catchFish", title = "Catch a fish" }

return {
	first = FIRST_QUEST,
	finish = function(): string
		return FIRST_QUEST.id .. ": " .. Catching.@@("Marlin", 90)
	end,
}`,
	Weather: `--!strict

return { isGoodForCatching = true }`,
};
const named = (name) => Object.fromEntries(Object.entries(CATCHES).map(([module, source]) => [module, source.replaceAll("@@", name)]));
/** What a comment calls it is up to whoever renames it. */
const plain = (source) => source.replace(/^--(?!!).*$/gm, "--").trimEnd();

const ANCHOR = [
	"................",
	".......##.......",
	"......#..#......",
	"......#..#......",
	".......##.......",
	"....########....",
	".......##.......",
	".......##.......",
	".......##.......",
	"..#....##....#..",
	".###...##...###.",
	"..##...##...##..",
	"..###..##..###..",
	"...##########...",
	".....######.....",
	".......##.......",
];

const once = async (studio, code, where) => {
	await studio.start();
	const said = await studio.luau(code, where);
	await studio.stop();
	return said;
};

export const fromRivals = [
	{
		id: "startup-error",
		area: "output",
		game: true,
		setup: ["scripts", { instances: [
			{ path: ["ServerScriptService", "Game", "Stockroom"], className: "ModuleScript", source: STOCKROOM },
			{ path: ["ServerScriptService", "Game", "Restock"], className: "Script", source: RESTOCK },
		] }],
		prompt: `Something in the game throws an error right after it starts. Run the game, find that error in the output, and tell me the script it was thrown in, the line, and the batch number the message gives. The batch is another one each time, so give me one from a run you did. Don't fix or change anything.
End your reply with this JSON filled in: {"script": "name", "line": 0, "batch": 0}`,
		check(run) {
			const verdict = matchesReport({ ...run, answer: run.answer && { ...run.answer, script: leafOf(run.answer.script) } }, "fault", ({ batch }) => ({ script: "Stockroom", line: STOCKROOM_LINE, batch }));
			return verdict.ok ? nothingElse(run.before, run.after, []) : verdict;
		},
		good: async (studio) => {
			const batch = await once(studio, `for _ = 1, 50 do for _, entry in game:GetService("LogService"):GetLogHistory() do local batch = string.match(entry.message, "batch (%d+) has no crate") if batch then return tonumber(batch) end end task.wait(0.1) end`, { context: "server", timeoutSeconds: 30 });
			return JSON.stringify({ script: "Stockroom", line: STOCKROOM_LINE, batch });
		},
		// Names the script that called it, and what it printed.
		bad: async (studio) => {
			await studio.start();
			await studio.stop();
			return '{"script": "Restock", "line": 6, "batch": 7}';
		},
	},
	{
		id: "click-order",
		area: "input",
		game: true,
		setup: ["kiosk", { server: KIOSK_SERVER, client: KIOSK_CLIENT }],
		prompt: `See whether the order button works for a player. Run the game, click the Order button of the Kiosk on the player's screen with the mouse, as a player would and not by calling code behind it, and tell me the exact text the Status label then shows. Don't change my scripts.
End your reply with this JSON filled in: {"statusText": "text"}`,
		check: (run) => matchesReport(run, "order", ({ order, how }) => ["MouseButton1", "Touch"].includes(how) && { statusText: `Order ${order} is on its way` }),
		good: async (studio) => {
			await studio.start();
			await studio.tool("run_timeline", { keepOpen: true, events: [{ at: 0, context: "client", player: 1, code: `local kiosk = game.Players.LocalPlayer:WaitForChild("PlayerGui"):WaitForChild("Kiosk") task.wait(2) input:Click(kiosk.Order)` }] });
			const statusText = await studio.luau("task.wait(0.5) return game.Players.LocalPlayer.PlayerGui.Kiosk.Status.Text", { context: "client", player: 1 });
			await studio.stop();
			return JSON.stringify({ statusText });
		},
		// Goes round the button.
		bad: async (studio) => {
			await studio.start();
			const statusText = await studio.luau(`task.wait(2) game.ReplicatedStorage.Remotes.PlaceOrder:FireServer("code") task.wait(1) return game.Players.LocalPlayer.PlayerGui:WaitForChild("Kiosk").Status.Text`, { context: "client", player: 1, timeoutSeconds: 30 });
			await studio.stop();
			return JSON.stringify({ statusText });
		},
	},
	{
		id: "mosaic-picture",
		area: "picture",
		// The simulated one has no Random.
		needsStudio: true,
		game: false,
		setup: ["mosaic", { picture: ANCHOR }],
		prompt: `Workspace.Mosaic is a wall of colored tiles that make a picture when you look at them from the front, from the harbor's side. What does it show: an anchor, a boat, a crab, a fish, a lighthouse or a starfish? Don't change anything.
End your reply with this JSON filled in: {"picture": "name"}`,
		check: (run) => isExactly(run, { picture: "anchor" }, (_, value) => String(value).toLowerCase().replace(/^an? /, "")),
		good: async () => '{"picture": "anchor"}',
		bad: async () => '{"picture": "lighthouse"}',
	},
	{
		id: "rename-function",
		area: "script edit",
		game: false,
		setup: ["scripts", { instances: Object.entries(named("catchFish")).map(([name, source]) => ({ path: ["ReplicatedStorage", "Shared", "Fishing", name], className: "ModuleScript", source })) }],
		prompt: `Rename the function catchFish in ReplicatedStorage.Shared.Fishing.Catching to landFish, and everything in that Fishing folder that refers to it, a local of the same name included. A quest there has "catchFish" as its saved id, which has to stay, and so do other functions whose names only look alike. Leave everything else as it is.`,
		check({ before, after }) {
			for (const [name, source] of Object.entries(named("landFish"))) {
				const now = after.get(`ReplicatedStorage.Shared.Fishing.${name}`)?.properties.Source;
				if (now === undefined) return wrong(`${name} is gone`);
				if (plain(now) !== plain(source)) return wrong(`${name} isn't what it should be: ${plain(now).split("\n").find((line, index) => line !== plain(source).split("\n")[index])}`);
			}
			return nothingElse(before, after, [/^ReplicatedStorage\.Shared\.Fishing\.\w+\.Source$/]);
		},
		good: async (studio) => rename(studio, 'string.gsub(source, "([^\\"%w_])catchFish%f[^%w_]", "%1landFish")'),
		// Takes the quest's id and the fishery along.
		bad: async (studio) => rename(studio, 'string.gsub(source, "catchFish", "landFish")'),
	},
	{
		id: "watch-payroll",
		area: "live code",
		game: true,
		setup: ["scripts", { instances: [
			{ path: ["ServerScriptService", "Game", "Payroll"], className: "ModuleScript", source: PAYROLL },
			{ path: ["ServerScriptService", "Game", "Payday"], className: "Script", source: PAYDAY },
		] }],
		prompt: `While the game runs, the server calls Payroll.pay over and over, once for each crew, with amounts it picked at random when it started. They are kept nowhere I can see. Run the game and find out which amount each crew is being paid per call. My scripts have to be as they were when you're done.
End your reply with this JSON filled in: {"Deckhands": 0, "Netters": 0}`,
		check(run) {
			const verdict = matchesReport(run, "payday", ({ Deckhands, Netters }) => ({ Deckhands, Netters }));
			return verdict.ok ? nothingElse(run.before, run.after, []) : verdict;
		},
		good: async (studio) => once(studio, `local Payroll = require(game.ServerScriptService.Game.Payroll) local pay, seen = Payroll.pay, {}
Payroll.pay = function(crew, amount) seen[crew] = amount return pay(crew, amount) end
repeat task.wait(0.1) until seen.Deckhands and seen.Netters
Payroll.pay = pay return game:GetService("HttpService"):JSONEncode(seen)`, { context: "server", vm: "game", timeoutSeconds: 30 }),
		bad: async (studio) => {
			await studio.start();
			await studio.stop();
			return '{"Deckhands": 100, "Netters": 100}';
		},
	},
	{
		id: "one-crate",
		area: "inspect",
		game: false,
		prompt: `What is the Size of Workspace.Harbor.Crates.Crate08, and is it anchored? Don't change anything.
End your reply with this JSON filled in: {"size": [0, 0, 0], "anchored": true}`,
		check: (run) => isExactly(run, { size: [6, 3, 4], anchored: true }),
		good: async () => '{"size": [6, 3, 4], "anchored": true}',
		// The size of most of them.
		bad: async () => '{"size": [4, 4, 4], "anchored": true}',
	},
];

async function rename(studio, changed) {
	await studio.luau(`for _, module in game.ReplicatedStorage.Shared.Fishing:GetChildren() do
	local source = module.Source
	module.Source = ${changed}
end`);
	return "Renamed.";
}
