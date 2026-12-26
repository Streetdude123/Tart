--!strict

local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local Analytics = require(script.Parent.Analytics)
local Wallets = require(script.Parent.Wallets)

local ISLANDS = { "Brannock", "Cairn", "Dunmore", "Eriskay", "Foula", "Gometra", "Hirta", "Islay" }
local PAUSE = 3

local castOff = ReplicatedStorage:WaitForChild("Remotes"):WaitForChild("CastOff") :: RemoteEvent
local random = Random.new()
local leftAt = 0

castOff.OnServerEvent:Connect(function(caller: Player, how: unknown)
	if os.clock() - leftAt < PAUSE then return end
	leftAt = os.clock()
	local wage = random:NextInteger(15, 95)
	local texts: { string } = {}
	local callersText = ""
	random:Shuffle(ISLANDS)
	for index, player in Players:GetPlayers() do
		local text = `Bound for {ISLANDS[index]}, {wage} coins each`
		Wallets.stat(player, "Coins").Value += wage
		castOff:FireClient(player, text)
		if player == caller then callersText = text else table.insert(texts, text) end
	end
	Analytics.send("voyage", { players = #texts + 1, caller = callersText, other = texts[1], wage = wage, how = how })
end)
