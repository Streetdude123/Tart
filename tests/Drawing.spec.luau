--!strict

local loadPlugin = require("./loadPlugin")

local task = require("@lune/task")

local Spec = {}

local Scope = loadPlugin("Exec/Scope")

local function fakeWorld(): any
	local workspace: any = { Name = "Workspace", Parent = { Name = "Game" } }
	local parts: { any } = {}
	local function folder(name: string): any
		return { Name = name, Parent = workspace }
	end
	local function add(parent: any, name: string, triangles: number, was: number?)
		table.insert(parts, {
			Name = name, Parent = parent, triangles = triangles, was = was or 0, LocalTransparencyModifier = was or 0,
			IsA = function(): boolean return false end,
		})
	end
	function workspace.QueryDescendants(): { any } return parts end

	local Stats: any = { ShadowsTriangleCount = 0, ShadowsDrawcallCount = 0 }
	-- What is hidden now is missing from the counts of the next frame but one.
	local shown, drawn = {}, {}
	local function draw()
		shown, drawn = drawn, { triangles = 0, calls = 0 }
		for _, part in parts do
			if part.LocalTransparencyModifier >= 1 then continue end
			drawn.triangles += part.triangles
			drawn.calls += 1
		end
		Stats.SceneTriangleCount, Stats.SceneDrawcallCount = shown.triangles, shown.calls
	end
	draw()
	draw()
	local world: any = { framesLeft = math.huge }
	local Drawing = loadPlugin("Lib/Drawing", {
		drawn = { Frames = function(count: number): boolean
			for _ = 1, count do
				task.wait()
				if world.framesLeft <= 0 then return false end
				world.framesLeft -= 1
				draw()
			end
			return true
		end },
		modules = { Blame = loadPlugin("Lib/Blame"), Verdict = loadPlugin("Lib/Verdict") },
		globals = { workspace = workspace, game = { GetService = function(): any return Stats end } },
	})
	function world.hiddenCount(): number
		local count = 0
		for _, part in parts do
			if part.LocalTransparencyModifier ~= part.was then count += 1 end
		end
		return count
	end
	world.folder, world.add, world.Drawing = folder, add, Drawing
	return world
end

-- The statues are few parts with most triangles, so counting parts would name the town.
local function town(): any
	local world = fakeWorld()
	local houses, museum = world.folder("Town"), world.folder("Museum")
	for _ = 1, 30 do
		world.add(houses, "Brick", 100, 0.5)
	end
	for _ = 1, 3 do
		world.add(museum, "Statue", 200_000)
	end
	world.add(museum, "Bench", 50)
	return world
end

local function byTriangles(triangles: number): number
	return triangles
end

Spec["the place with most triangles is named, and every part is as it was"] = function()
	local world = town()
	local culprits = world.Drawing.Places(byTriangles)
	assert(#culprits == 1 and culprits[1].name == "Workspace.Museum.Statue x3", culprits[1] and culprits[1].name)
	assert(culprits[1].amount == "600k triangles in 3 draw calls", culprits[1].amount)
	assert(world.hiddenCount() == 0, `{world.hiddenCount()} parts changed`)
end

Spec["one heavy model among a hundred light ones is found"] = function()
	local world = fakeWorld()
	local map = world.folder("Map")
	for index = 1, 100 do
		world.add({ Name = `Hut{index}`, Parent = map }, "Wall", 100)
	end
	world.add({ Name = "Palace", Parent = map }, "Gate", 900_000)
	local culprits = world.Drawing.Places(byTriangles)
	assert(#culprits == 1 and culprits[1].name == "Workspace.Map.Palace.Gate", culprits[1].name)
	assert(world.hiddenCount() == 0, `{world.hiddenCount()} parts changed`)
end

Spec["parts come back when it is stopped midway"] = function()
	local world = town()
	local scope = Scope.Root(Scope.Deadline(), 0)
	Scope.Spawn(scope, world.Drawing.Places, byTriangles)
	while world.hiddenCount() == 0 do
		task.wait()
	end
	Scope.Stop(scope)
	Scope.Clean(scope)
	assert(world.hiddenCount() == 0, `{world.hiddenCount()} parts changed`)
end

Spec["two heavy models far apart among a hundred light ones are told as the place they share"] = function()
	local world = fakeWorld()
	local map = world.folder("Map")
	for index = 1, 100 do
		world.add({ Name = `Hut{index}`, Parent = map }, "Wall", 100)
	end
	for _, name in { "Arch", "Zoo" } do
		world.add({ Name = name, Parent = map }, "Gate", 400_000)
	end
	local culprits = world.Drawing.Places(byTriangles)
	assert(#culprits == 1 and culprits[1].name == "Workspace.Map", `{#culprits}: {culprits[1].name}`)
end

Spec["it doesn't go on hiding once what is left can't be heavy"] = function()
	local world = fakeWorld()
	local tower = world.folder("Tower")
	for _ = 1, 5 do
		world.add(tower, "Floor", 100_000)
	end
	for index = 1, 10 do
		world.add(world.folder(`Hut{index}`), "Wall", 100)
	end
	world.framesLeft = 100
	assert(world.Drawing.Places(byTriangles)[1].name == "Workspace.Tower.Floor x5")
	assert(world.framesLeft == 88, `{100 - world.framesLeft} frames for three rounds of one`)
end

Spec["parts come back when Studio stops drawing midway"] = function()
	local world = town()
	world.framesLeft = 3
	world.Drawing.Places(byTriangles)
	assert(world.framesLeft == 0 and world.hiddenCount() == 0, `{world.hiddenCount()} parts changed`)
end

Spec["nothing is blamed when Studio draws no frame to measure"] = function()
	local world = town()
	world.framesLeft = 0
	local culprits = world.Drawing.Places(byTriangles)
	assert(#culprits == 0, culprits[1] and `{culprits[1].name} {culprits[1].amount}`)
end

return Spec
