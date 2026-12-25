--!strict

-- Names what in the world costs the client's drawing. Roblox counts only the whole picture, so this hides one place after
-- another for a frame and sees what goes away. Hiding is by LocalTransparencyModifier, which no other player sees.

local RunService = game:GetService("RunService")
local Stats: any = game:GetService("Stats")

local Blame = require(script.Parent.Blame)
local Scope = require(script.Parent.Parent.Exec.Scope)
local Verdict = require(script.Parent.Verdict)

-- To hide in one round, each of which takes a second or so where Studio draws 15 frames a second.
local MOST_GROUPS = 12
local MOST_ROUNDS = 6
-- A change shows in the counts of the next frame but one.
local SETTLE_FRAMES = 2

local Drawing = {}

function Drawing.Count(): (number, number)
	return Stats.SceneTriangleCount + Stats.ShadowsTriangleCount, Stats.SceneDrawcallCount + Stats.ShadowsDrawcallCount
end

local function settled(): (number, number)
	for _ = 1, SETTLE_FRAMES do
		RunService.PreRender:Wait()
	end
	return Drawing.Count()
end

local function partsOf(node: Blame.Node, into: { BasePart }): { BasePart }
	for _, part in node.items do
		table.insert(into, part :: BasePart)
	end
	for _, child in node.children do
		partsOf(child, into)
	end
	return into
end

-- What is right under `place`, in lumps when that is too much to hide one by one.
local function lumpsOf(place: Blame.Node): ({ Blame.Node }, { [Blame.Node]: boolean })
	local nodes: { Blame.Node } = {}
	for _, child in place.children do
		table.insert(nodes, child)
	end
	table.sort(nodes, function(a, b)
		if a.cost ~= b.cost then return a.cost > b.cost end
		return a.path < b.path
	end)
	local isLump: { [Blame.Node]: boolean } = {}
	if #nodes <= MOST_GROUPS then return nodes, isLump end
	local lumps: { Blame.Node } = {}
	local size = math.ceil(#nodes / MOST_GROUPS)
	for first = 1, #nodes, size do
		local lump: Blame.Node = { path = place.path, cost = 0, items = {}, count = 1, children = {} }
		for index = first, math.min(first + size - 1, #nodes) do
			lump.children[nodes[index].path] = nodes[index]
		end
		table.insert(lumps, lump)
		isLump[lump] = true
	end
	return lumps, isLump
end

-- `weigh` turns triangles and draw calls into what is over its limit.
function Drawing.Places(weigh: (triangles: number, drawCalls: number) -> number): { Verdict.Culprit }
	local costs: { [Instance]: number } = {}
	for _, part in workspace:QueryDescendants("BasePart") do
		if not part:IsA("Terrain") and (part :: BasePart).LocalTransparencyModifier < 1 then costs[part] = 1 end
	end
	local hidden: { [BasePart]: number } = {}
	local function unhide()
		for part, was in hidden do
			part.LocalTransparencyModifier = was
		end
		table.clear(hidden)
	end
	local show = Scope.Owe(unhide)

	local amounts: { [Blame.Node]: string } = {}
	-- Hides them one after another, and sets the cost of each to what went away.
	local function measure(nodes: { Blame.Node }): number
		local triangles, drawCalls = settled()
		local all = weigh(triangles, drawCalls)
		for _, node in nodes do
			for _, part in partsOf(node, {}) do
				hidden[part] = part.LocalTransparencyModifier
				part.LocalTransparencyModifier = 1
			end
			local trianglesLeft, callsLeft = settled()
			node.cost = weigh(triangles, drawCalls) - weigh(trianglesLeft, callsLeft)
			amounts[node] = `{Verdict.Count(math.max(triangles - trianglesLeft, 0))} triangles in {math.max(drawCalls - callsLeft, 0)} draw calls`
			triangles, drawCalls = trianglesLeft, callsLeft
		end
		unhide()
		return all
	end

	-- `named` is the last place looked into that isn't a lump of several.
	local place = Blame.Tree(costs)
	local named = place
	local found: { Blame.Node } = {}
	for _ = 1, MOST_ROUNDS do
		local lumps, isLump = lumpsOf(place)
		if #lumps == 0 then break end
		local heavy, isOne = Blame.Heaviest(lumps, measure(lumps))
		if isOne then
			place = heavy[1]
			if not isLump[place] then
				named = place
				found = { place }
			end
			continue
		end
		local several: { Blame.Node } = {}
		for _, node in heavy do
			if not isLump[node] then table.insert(several, node) end
		end
		if #several > 0 then found = several end
		break
	end
	show()
	if #found == 0 then return { { name = named.path, amount = "all over", weight = 1 } } end
	local culprits: { Verdict.Culprit } = {}
	for _, node in found do
		table.insert(culprits, { name = Blame.Name(node), amount = amounts[node], weight = node.cost })
	end
	return Verdict.Worst(culprits)
end

return Drawing
