--!strict

-- Finds the place in the game that a cost comes from: the deepest one that still holds most of it. Siblings with one name
-- count as one, so a map's 500 trees are one place. Engine-free, spec'd in tests/.

export type Node = { path: string, cost: number, items: { Instance }, count: number, children: { [string]: Node } }

-- What was above each instance when it was first seen, as it may be gone by the time it's blamed.
export type Homes = { [Instance]: Instance }

export type Place = { name: string, share: number }

-- One child with this much of its parent's cost is where to look.
local MOST = 0.8
-- Else those with this much each are, and without any, it's the parent.
local SOME = 0.2

local Blame = {}

local function newNode(path: string): Node
	return { path = path, cost = 0, items = {}, count = 0, children = {} }
end

function Blame.Remember(homes: Homes, instance: Instance)
	local at = instance
	while not homes[at] do
		local parent = at.Parent
		if not parent then return end
		homes[at] = parent
		at = parent
	end
end

function Blame.Tree(costs: { [Instance]: number }, homes: Homes?): Node
	local root = newNode("game")
	local nodes: { [Instance]: Node } = {}
	local function nodeOf(instance: Instance): Node
		local known = nodes[instance]
		if known then return known end
		local parent = if homes and homes[instance] then homes[instance] else instance.Parent
		if not parent then return root end
		local above = nodeOf(parent)
		local node = above.children[instance.Name]
		if not node then
			node = newNode(if above == root then instance.Name else `{above.path}.{instance.Name}`)
			above.children[instance.Name] = node
		end
		node.count += 1
		nodes[instance] = node
		return node
	end
	for instance, cost in costs do
		local node = nodeOf(instance)
		node.cost += cost
		table.insert(node.items, instance)
	end
	local function total(node: Node): number
		for _, child in node.children do
			node.cost += total(child)
		end
		return node.cost
	end
	total(root)
	return root
end

function Blame.Name(node: Node): string
	return if node.count > 1 then `{node.path} x{node.count}` else node.path
end

-- Those of `children` to look at instead of their parent, worst first, and whether there's just one to look into.
function Blame.Heaviest(children: { [any]: Node }, all: number): ({ Node }, boolean)
	local heavy: { Node } = {}
	for _, child in children do
		if child.cost >= all * SOME then table.insert(heavy, child) end
	end
	table.sort(heavy, function(a, b)
		if a.cost ~= b.cost then return a.cost > b.cost end
		return a.path < b.path
	end)
	local isOne = heavy[1] ~= nil and heavy[1].cost >= all * MOST
	return if isOne then { heavy[1] } else heavy, isOne
end

-- Worst first.
function Blame.Places(costs: { [Instance]: number }, homes: Homes?): { Place }
	local root = Blame.Tree(costs, homes)
	if root.cost <= 0 then return {} end
	local found = { root }
	while true do
		local heavy, isOne = Blame.Heaviest(found[1].children, found[1].cost)
		if #heavy > 0 then found = heavy end
		if not isOne then break end
	end
	local places: { Place } = {}
	for _, node in found do
		table.insert(places, { name = Blame.Name(node), share = node.cost / root.cost })
	end
	return places
end

return Blame
