--!strict

local loadPlugin = require("./loadPlugin")

local Spec = {}

local Blame = loadPlugin("Lib/Blame")

local GAME = { Name = "Game" }
local WORKSPACE = { Name = "Workspace", Parent = GAME }

local function child(parent: any, name: string): any
	return { Name = name, Parent = parent }
end

local function described(costs: { [any]: number }): string
	local parts: { string } = {}
	for _, place in Blame.Places(costs) do
		table.insert(parts, string.format("%s %.2f", place.name, place.share))
	end
	return table.concat(parts, ", ")
end

Spec["it goes down to the deepest place that still holds most of the cost"] = function()
	local town = child(child(WORKSPACE, "Map"), "Town")
	local costs: { [any]: number } = { [child(WORKSPACE, "Baseplate")] = 10 }
	for index = 1, 9 do
		costs[child(town, `House{index}`)] = 10
	end
	assert(described(costs) == "Workspace.Map.Town 0.90", described(costs))
end

Spec["siblings with one name are one place, also for what is inside them"] = function()
	local forest = child(WORKSPACE, "Forest")
	local costs: { [any]: number } = { [child(forest, "Rock")] = 5 }
	for _ = 1, 500 do
		costs[child(child(forest, "Tree"), "Leaves")] = 1
	end
	assert(described(costs) == "Workspace.Forest.Tree.Leaves x500 0.99", described(costs))
end

Spec["two places that cost about the same are both named, worst first, and crumbs aren't"] = function()
	local costs = {
		[child(child(WORKSPACE, "Cars"), "Wheel")] = 55,
		[child(child(WORKSPACE, "Boats"), "Hull")] = 40,
		[child(WORKSPACE, "Lamp")] = 5,
	}
	assert(described(costs) == "Workspace.Cars 0.55, Workspace.Boats 0.40", described(costs))
end

Spec["what is gone by the time it's blamed is named by where it was"] = function()
	local house = child(WORKSPACE, "House")
	local homes = {}
	Blame.Remember(homes, house)
	house.Parent = nil
	assert(Blame.Places({ [house] = 1 }, homes)[1].name == "Workspace.House")
end

Spec["no cost names no place"] = function()
	assert(#Blame.Places({}) == 0 and #Blame.Places({ [child(WORKSPACE, "Lamp")] = 0 }) == 0)
end

return Spec
