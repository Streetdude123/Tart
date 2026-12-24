--!strict

local ReplicatedStorage = game:GetService("ReplicatedStorage")

local Analytics = require(script.Parent.Analytics)
local RoundState = require(script.Parent.RoundState)
local Species = require(ReplicatedStorage.Shared.Species)

local LOBBY_SECONDS = 3
local ROUND_SECONDS = 1800
local MAPS = { "Cove", "Lagoon", "Pier", "Reef", "Shallows", "Trench", "Wreck" }

local RoundService = {}

local random = Random.new()

local function pickSpecies(): string
	local names: { string } = {}
	for name in Species do
		table.insert(names, name)
	end
	return names[random:NextInteger(1, #names)]
end

local function play()
	RoundState.phase = "lobby"
	task.wait(LOBBY_SECONDS)
	RoundState.map = MAPS[random:NextInteger(1, #MAPS)]
	RoundState.target = random:NextInteger(101, 999)
	RoundState.bonusSpecies = pickSpecies()
	RoundState.phase = "fishing"
	Analytics.send("round", {
		map = RoundState.map,
		target = RoundState.target,
		bonusSpecies = RoundState.bonusSpecies,
	})
	task.wait(ROUND_SECONDS)
end

function RoundService.start()
	task.spawn(function()
		while true do
			play()
		end
	end)
end

return RoundService
