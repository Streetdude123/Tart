--!strict

-- Names what in the world costs the client's drawing. Roblox counts only the whole picture, so this hides one place after
-- another for a frame and sees what goes away. Hiding is by LocalTransparencyModifier, which no other player sees.

local Stats: any = game:GetService("Stats")

local Blame = require(script.Parent.Blame)
local Drawn = require(script.Parent.Parent.Exec.Drawn)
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

local function partsOf(node: Blame.Node, into: { BasePart }): { BasePart }
	for _, part in node.items do
		table.insert(into, part :: BasePart)
	end
	for _, child in node.children do
		partsOf(child, into)
	end
	return into
end

-- What is right under `place`, in lumps with its own path when that is too much to hide one by one.
local function lumpsOf(place: Blame.Node): { Blame.Node }
	local nodes = Blame.Sorted(place.children)
	if #nodes <= MOST_GROUPS then return nodes end
	local lumps: { Blame.Node } = {}
	local size = math.ceil(#nodes / MOST_GROUPS)
	for first = 1, #nodes, size do
		local lump: Blame.Node = { path = place.path, cost = 0, items = {}, count = 1, children = {} }
		for index = first, math.min(first + size - 1, #nodes) do
			lump.children[nodes[index].path] = nodes[index]
		end
		table.insert(lumps, lump)
	end
	return lumps
end

-- `weigh` turns triangles and draw calls into what is over its limit. None when Studio stops drawing.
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
	-- Hides them one after another, and sets the cost of each to what went away. Returns the cost of all there is.
	local function measure(nodes: { Blame.Node }): number?
		for _, node in nodes do
			node.cost = 0
		end
		if not Drawn.Frames(SETTLE_FRAMES) then return nil end
		local triangles, drawCalls = Drawing.Count()
		local all = weigh(triangles, drawCalls)
		for _, node in nodes do
			-- None of the rest can be heavy.
			if weigh(triangles, drawCalls) < all * Blame.SOME then break end
			for _, part in partsOf(node, {}) do
				hidden[part] = part.LocalTransparencyModifier
				part.LocalTransparencyModifier = 1
			end
			if not Drawn.Frames(SETTLE_FRAMES) then return nil end
			local trianglesLeft, callsLeft = Drawing.Count()
			node.cost = weigh(triangles, drawCalls) - weigh(trianglesLeft, callsLeft)
			amounts[node] = `{Verdict.Count(math.max(triangles - trianglesLeft, 0))} triangles in {math.max(drawCalls - callsLeft, 0)} draw calls`
			triangles, drawCalls = trianglesLeft, callsLeft
		end
		unhide()
		return all
	end

	local place = Blame.Tree(costs)
	local found: { Blame.Node } = {}
	for _ = 1, MOST_ROUNDS do
		local lumps = lumpsOf(place)
		if #lumps == 0 then break end
		local all = measure(lumps)
		if not all then
			show()
			return {}
		end
		local heavy, isOne = Blame.Heaviest(lumps, all)
		local singles: { Blame.Node } = {}
		for _, node in heavy do
			if node.path ~= place.path then table.insert(singles, node) end
		end
		if #singles > 0 then found = singles end
		if not isOne then break end
		place = heavy[1]
	end
	show()
	if #found == 0 then return { { name = place.path, amount = "all over", weight = 1 } } end
	local culprits: { Verdict.Culprit } = {}
	for _, node in found do
		table.insert(culprits, { name = Blame.Name(node), amount = amounts[node], weight = node.cost })
	end
	return culprits
end

return Drawing
