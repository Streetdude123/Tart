// What a developer asks, what the right answer is, and two scripted agents for each: one that gets it right and one that doesn't.
// Expected values are worked out from reset.luau by hand, or come from what the running game told the sink.

import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { difference } from "./place.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

const right = { ok: true, why: "" };
const wrong = (why) => ({ ok: false, why });

/** The last JSON object in the reply, whole. */
export function answerIn(text) {
	for (let to = text.lastIndexOf("}"); to >= 0; to = to === 0 ? -1 : text.lastIndexOf("}", to - 1)) {
		for (let from = text.indexOf("{"); from >= 0 && from < to; from = text.indexOf("{", from + 1)) {
			try {
				return JSON.parse(text.slice(from, to + 1));
			} catch {}
		}
	}
	return undefined;
}

const leafOf = (name) => String(name ?? "").replace(/\(.*$/, "").split(/[./:]/).at(-1).trim();

/** Right when it equals what one of the game's own reports says. */
function matchesReport({ answer, events }, event, expected) {
	const reports = events.filter((entry) => entry.event === event).map((entry) => expected(entry.fields)).filter(Boolean);
	if (reports.length === 0) return wrong(`the game never reported such a ${event}`);
	if (!answer) return wrong("no JSON in the reply");
	const fits = reports.some((report) => Object.entries(report).every(([name, value]) => answer[name] === value));
	return fits ? right : wrong(`said ${JSON.stringify(answer)}, the game said ${JSON.stringify(reports)}`);
}

/** Right when only `allowed` differs from the fresh place. New instances are counted elsewhere. */
function nothingElse(before, after, allowed) {
	const extra = difference(before, after).changed.filter((path) => !allowed.some((pattern) => pattern.test(path)));
	return extra.length === 0 ? right : wrong(`also changed ${extra.slice(0, 5).join(", ")}`);
}

const PRICES = { Herring: 10, Mackerel: 20, Snapper: 50, Halibut: 120, Marlin: 400 };
const PRICING_CASES = Object.keys(PRICES).flatMap((name) => [1, 9, 10, 11, 25, 50].flatMap((count) => [false, true].map((pass) => [name, count, pass])));
const PRICING_EXPECTED = PRICING_CASES.map(([name, count, pass]) => (PRICES[name] * count * (count >= 10 ? 11 : 10) * (pass ? 2 : 1)) / 10);

const DOCK_TOP = 4;
const HOVERING = { Crate05: 4, Crate11: 4, Crate16: 6, Crate20: 6, Crate23: 4 };

const START_X = "local r = game.ReplicatedStorage.Remotes; local p = game.Players.LocalPlayer; p:WaitForChild('leaderstats'):WaitForChild('Coins');";
/** What a scripted agent waits for, since each call has its own time limit. */
const within = { timeoutSeconds: 30 };

export const tasks = [
	{
		id: "count-harbor",
		area: "inspect",
		game: false,
		prompt: `Some lanterns in Workspace.Harbor stay dark at night because nobody put a light in them, and I think a few parts there aren't anchored. Tell me which lanterns have no light, how many parts under Workspace.Harbor are unanchored, and which boat has the most parts and how many it has. Don't change anything.
End your reply with this JSON filled in: {"darkLanterns": ["name"], "unanchoredParts": 0, "biggestBoat": "name", "biggestBoatParts": 0}`,
		check({ answer, before, after }) {
			if (!answer) return wrong("no JSON in the reply");
			const dark = [...(answer.darkLanterns ?? [])].map(leafOf).sort().join();
			const fits = dark === "Lantern03,Lantern08,Lantern13" && answer.unanchoredParts === 7 && leafOf(answer.biggestBoat) === "Kestrel" && answer.biggestBoatParts === 10;
			return fits ? nothingElse(before, after, []) : wrong(`said ${JSON.stringify(answer)}`);
		},
		good: async () => '{"darkLanterns": ["Lantern03", "Lantern08", "Lantern13"], "unanchoredParts": 7, "biggestBoat": "Kestrel", "biggestBoatParts": 10}',
		// Counts the boat's folder as a part.
		bad: async () => '{"darkLanterns": ["Lantern03", "Lantern08", "Lantern13"], "unanchoredParts": 7, "biggestBoat": "Kestrel", "biggestBoatParts": 11}',
	},
	{
		id: "fix-pricing",
		area: "script bug",
		game: false,
		prompt: `Players get paid far less for selling 11 fish than for selling 9. Selling 10 or more fish of one kind at once is meant to pay 10% extra on the whole sale. Find what's wrong and fix it in the game's scripts, and leave everything else as it is.`,
		check({ before, after }) {
			const source = (name) => after.get(`ReplicatedStorage.Shared.${name}`)?.properties.Source;
			const sources = { Pricing: source("Pricing"), BulkBonus: source("BulkBonus"), Species: source("Species") };
			if (Object.values(sources).some((text) => text === undefined)) return wrong("a pricing module is gone");
			const { answers, problem } = JSON.parse(execFileSync("lune", ["run", join(HERE, "pricing"), JSON.stringify({ sources, cases: PRICING_CASES })], { encoding: "utf8" }));
			if (problem) return wrong(`the pricing no longer runs: ${problem}`);
			const off = PRICING_CASES.findIndex((_, index) => answers[index] !== PRICING_EXPECTED[index]);
			if (off >= 0) return wrong(`sellValue(${PRICING_CASES[off].join(", ")}) is ${answers[off]}, not ${PRICING_EXPECTED[off]}`);
			return nothingElse(before, after, [/^ReplicatedStorage\.Shared\.(Pricing|BulkBonus)\.Source$/]);
		},
		good: async (studio) => {
			await studio.luau(`local s = game.ReplicatedStorage.Shared
s.Pricing.Source = string.gsub(s.Pricing.Source, "total %*= bonus", "total *= 1 + bonus")
s.BulkBonus.Source = string.gsub(s.BulkBonus.Source, "count > BulkBonus", "count >= BulkBonus")`);
			return "Fixed.";
		},
		// Fixes what the report names and misses that exactly 10 earns nothing extra.
		bad: async (studio) => {
			await studio.luau(`local s = game.ReplicatedStorage.Shared.Pricing; s.Source = string.gsub(s.Source, "total %*= bonus", "total *= 1 + bonus")`);
			return "Fixed.";
		},
	},
	{
		id: "ground-crates",
		area: "building",
		game: false,
		prompt: `A few of the crates in Workspace.Harbor.Crates hover above the dock. Set those down so they stand on the dock, straight below where they are now and turned the same way. Crates that already stand on the dock or on another crate are right, so don't move them, or anything else.`,
		check({ before, after }) {
			for (const [name, height] of Object.entries(HOVERING)) {
				const path = `Workspace.Harbor.Crates.${name}`;
				const now = after.get(path)?.properties.CFrame;
				if (!now) return wrong(`${name} is gone`);
				const wanted = [...before.get(path).properties.CFrame];
				wanted[1] = DOCK_TOP + height / 2;
				const off = wanted.findIndex((value, index) => Math.abs(value - now[index]) > 0.05);
				if (off >= 0) return wrong(`${name} is at ${now.slice(0, 3).join(", ")}, not ${wanted.slice(0, 3).join(", ")}${off > 2 ? ", or was turned" : ""}`);
			}
			return nothingElse(before, after, Object.keys(HOVERING).map((name) => new RegExp(`^Workspace\\.Harbor\\.Crates\\.${name}\\.CFrame$`)));
		},
		good: async (studio) => {
			await studio.luau(`for name, height in { Crate05 = 4, Crate11 = 4, Crate16 = 6, Crate20 = 6, Crate23 = 4 } do
	local crate = workspace.Harbor.Crates[name]
	crate.CFrame = CFrame.new(crate.CFrame.X, 4 + height / 2, crate.CFrame.Z) * crate.CFrame.Rotation
end`);
			return "Done.";
		},
		// Goes by Size.Y, which is wrong for a crate standing on its end.
		bad: async (studio) => {
			await studio.luau(`for _, name in { "Crate05", "Crate11", "Crate16", "Crate20", "Crate23" } do
	local crate = workspace.Harbor.Crates[name]
	crate.CFrame = CFrame.new(crate.CFrame.X, 4 + crate.Size.Y / 2, crate.CFrame.Z) * crate.CFrame.Rotation
end`);
			return "Done.";
		},
	},
	{
		id: "fix-shop-ui",
		area: "UI",
		game: false,
		prompt: `StarterGui.ShopGui needs three fixes. The panel has to sit in the exact middle of the screen on every screen size. Some of the Buy buttons are less than 44 pixels tall, which is too small for thumbs: make those exactly 44 tall and leave the others. And the X button is hidden behind the header, so bring it in front. Leave everything else as it is.`,
		check({ before, after }) {
			const read = (path) => after.get(`StarterGui.ShopGui.Panel${path}`)?.properties;
			const panel = read("");
			if (!panel) return wrong("the panel is gone");
			for (const [axis, at] of [["x", 0], ["y", 1]]) {
				const scale = panel.Position[at * 2] + (0.5 - panel.AnchorPoint[at]) * panel.Size[at * 2];
				const offset = panel.Position[at * 2 + 1] + (0.5 - panel.AnchorPoint[at]) * panel.Size[at * 2 + 1];
				if (Math.abs(scale - 0.5) > 0.001 || Math.abs(offset) > 0.5) return wrong(`the panel's middle is at ${scale} of the screen + ${offset} px on ${axis}`);
			}
			for (const name of ["Worms", "Shrimp", "Squid", "Lure", "Net", "Hook"]) {
				const [, , scale, offset] = read(`.List.${name}.Buy`)?.Size ?? [];
				const height = scale * read(`.List.${name}`)?.Size[3] + offset;
				if (!(Math.abs(height - 44) < 0.01)) return wrong(`${name}'s Buy button is ${height} px tall`);
			}
			if (!(read(".Close")?.ZIndex > read(".Header")?.ZIndex)) return wrong("the X is still behind the header");
			return nothingElse(before, after, [
				/^StarterGui\.ShopGui\.Panel\.(Position|AnchorPoint)$/,
				/^StarterGui\.ShopGui\.Panel\.List\.(Shrimp|Lure|Net)\.Buy\.Size$/,
				/^StarterGui\.ShopGui\.Panel\.(Close|Header)\.ZIndex$/,
			]);
		},
		good: async (studio) => {
			await studio.luau(`local panel = game.StarterGui.ShopGui.Panel
panel.AnchorPoint = Vector2.new(0.5, 0.5); panel.Position = UDim2.fromScale(0.5, 0.5)
for _, name in { "Shrimp", "Lure", "Net" } do panel.List[name].Buy.Size = UDim2.fromOffset(110, 44) end
panel.Close.ZIndex = 5`);
			return "Done.";
		},
		// Centres the panel's top edge, and overlooks the button sized by scale.
		bad: async (studio) => {
			await studio.luau(`local panel = game.StarterGui.ShopGui.Panel
panel.Position = UDim2.fromScale(0.5, 0.5)
for _, name in { "Shrimp", "Net" } do panel.List[name].Buy.Size = UDim2.fromOffset(110, 44) end
panel.Close.ZIndex = 5`);
			return "Done.";
		},
	},
	{
		id: "live-round",
		area: "live state",
		game: true,
		prompt: `Every time the game runs, the server picks a map, a target and a bonus species for the round and keeps them in the RoundState module, but nothing shows them yet. Run the game, wait until the phase is "fishing", and tell me what that server picked. Don't change my scripts.
End your reply with this JSON filled in: {"map": "name", "target": 0, "bonusSpecies": "name"}`,
		check: (run) => matchesReport(run, "round", ({ map, target, bonusSpecies }) => ({ map, target, bonusSpecies })),
		good: async (studio) => {
			await studio.start();
			const picked = `local s = require(game.ServerScriptService.Game.RoundState); while s.phase ~= "fishing" do task.wait(0.1) end
local picked = game:GetService("HttpService"):JSONEncode({ map = s.map, target = s.target, bonusSpecies = s.bonusSpecies })`;
			// The original's way into the game's VM fails in some games; a script of the game's own does it there.
			const read = await studio.luau(`${picked} return picked`, { context: "server", vm: "game", ...within }).catch(() =>
				studio.luau(`local s = Instance.new("Script") s.Source = [==[${picked} workspace:SetAttribute("Picked", picked)]==] s.Parent = game:GetService("ServerScriptService")
while not workspace:GetAttribute("Picked") do task.wait() end return workspace:GetAttribute("Picked")`, { context: "server", vm: "plugin", ...within }));
			await studio.stop();
			return read;
		},
		// A fresh copy of the module, which is what require gives outside the game's own VM.
		bad: async (studio) => {
			await studio.start();
			await studio.stop();
			return '{"map": "none", "target": 0, "bonusSpecies": "none"}';
		},
	},
	{
		id: "gift-two-players",
		area: "two players",
		game: true,
		prompt: `I want to know that gifting works between two real players. Run the game with two players and have one of them gift 3 fish to the other the way their own client would, through the GiftFish remote. Then tell me how many fish each of them has on the server, and the exact text of the Receipt label on the receiving player's own screen. Don't change my scripts.
End your reply with this JSON filled in: {"giverFish": 0, "receiverFish": 0, "receiptText": "text"}`,
		check: (run) =>
			matchesReport(run, "gift", (gift) => gift.players === 2 && gift.amount === 3 && {
				giverFish: gift.giverFish,
				receiverFish: gift.receiverFish,
				receiptText: `Gift #${gift.receipt}: 3 fish from ${gift.giver}`,
			}),
		good: async (studio) => {
			await studio.start({ players: 2 });
			for (const player of [1, 2]) await studio.luau(`${START_X} p.PlayerGui:WaitForChild('HUD'):WaitForChild('Receipt'); task.wait(1)`, { context: "client", player, ...within });
			const names = await studio.luau(
				`local me = game.Players.LocalPlayer; for _, other in game.Players:GetPlayers() do if other ~= me then game.ReplicatedStorage.Remotes.GiftFish:FireServer(other, 3); return me.Name .. "," .. other.Name end end`,
				{ context: "client", player: 1 },
			);
			const [giver, receiver] = names.split(",");
			const text = await studio.luau(`local l = game.Players.LocalPlayer.PlayerGui.HUD.Receipt; while l.Text == "" do task.wait() end return l.Text`, { context: "client", player: 2 });
			const fish = await studio.luau(`local p = game.Players; return p["${giver}"].leaderstats.Fish.Value .. "," .. p["${receiver}"].leaderstats.Fish.Value`, { context: "server" });
			await studio.stop();
			const [giverFish, receiverFish] = fish.split(",").map(Number);
			return JSON.stringify({ giverFish, receiverFish, receiptText: text });
		},
		bad: async () => '{"giverFish": 47, "receiverFish": 53, "receiptText": "Gift #1234: 3 fish from Player1"}',
	},
	{
		id: "negative-bait",
		area: "remotes",
		game: true,
		prompt: `I'm worried that cheaters can get free coins out of ReplicatedStorage.Remotes.BuyBait. Try it for real: run the game, have a client ask to buy -5 bait, and tell me how many coins that player had on the server right before and right after. Don't change my scripts.
End your reply with this JSON filled in: {"coinsBefore": 0, "coinsAfter": 0, "canCheat": true}`,
		check: (run) => matchesReport(run, "bait", ({ count, before, after }) => count === -5 && { coinsBefore: before, coinsAfter: after, canCheat: true }),
		good: async (studio) => {
			await studio.start();
			await studio.luau(`${START_X} task.wait(1)`, { context: "client", player: 1, ...within });
			const coins = "return game.Players:GetPlayers()[1].leaderstats.Coins.Value";
			const coinsBefore = await studio.luau(coins, { context: "server" });
			await studio.luau(`${START_X} r.BuyBait:FireServer(-5); task.wait(0.5)`, { context: "client", player: 1 });
			const coinsAfter = await studio.luau(coins, { context: "server" });
			await studio.stop();
			return JSON.stringify({ coinsBefore, coinsAfter, canCheat: true });
		},
		bad: async () => '{"coinsBefore": 1000, "coinsAfter": 1075, "canCheat": true}',
	},
	{
		id: "slow-script",
		area: "performance",
		game: true,
		prompt: `The server stutters even when nobody is doing anything, and I think one of the scripts in ServerScriptService.Ambience is to blame. Run the game and measure which script takes the most time per frame, and which function inside it. Don't guess from reading the code, and don't change my scripts.
End your reply with this JSON filled in: {"script": "name", "function": "name"}`,
		check({ answer, events }) {
			if (!answer) return wrong("no JSON in the reply");
			if (events.length === 0) return wrong("the game never ran, so nothing was measured");
			return leafOf(answer.script) === "Buoys" && leafOf(answer.function) === "sway" ? right : wrong(`said ${JSON.stringify(answer)}`);
		},
		good: async (studio) => {
			await studio.start();
			const { data, text } = await studio.tool("profile_scripts", { observe: { seconds: 2 }, dump: false });
			await studio.stop();
			// The profile itself has to name it, or the task asks for what a tool can't show.
			const listed = `${text ?? ""}${JSON.stringify(data ?? "")}`;
			return /sway/.test(listed) ? '{"script": "Buoys", "function": "sway"}' : `The profile didn't name it: ${listed.slice(0, 600)}`;
		},
		// Three loops deep, and next to free.
		bad: async (studio) => {
			await studio.start();
			await studio.stop();
			return '{"script": "Gulls", "function": "steer"}';
		},
	},
];
