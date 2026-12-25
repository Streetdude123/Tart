--!strict

local serde = require("@lune/serde")

local loadPlugin = require("./loadPlugin")

local Spec = {}

local Samples = loadPlugin("Lib/Samples")

-- Laid out like the example in create.roblox.com/docs/studio/optimization/scriptprofiler.
local DOCUMENTED = {
	Version = 2,
	SessionStartTime = 1000,
	SessionEndTime = 1500,
	Categories = { { Name = "Heartbeat", NodeId = 1 } },
	Nodes = {
		{ TotalDuration = 10000, FunctionIds = { 1, 4 }, NodeIds = { 2, 6 } },
		{ TotalDuration = 7000, FunctionIds = { 2 }, NodeIds = { 3 } },
		{ TotalDuration = 5000, FunctionIds = { 1, 3 }, NodeIds = { 4, 5 } },
		{ TotalDuration = 1000 },
		{ TotalDuration = 3000 },
		{ TotalDuration = 3000, FunctionIds = { 3 }, NodeIds = { 7 } },
		{ TotalDuration = 2000 },
	},
	Functions = {
		{ Source = "ServerScriptService.Shop", Name = "update", Line = 4, TotalDuration = 7000 },
		{ Source = "ServerScriptService.Shop", Line = 9, TotalDuration = 5000 },
		{ Source = "[C]", Name = "WorldRoot.Raycast", TotalDuration = 5000 },
		{ Source = "Tart.Bridge", Name = "poll", Line = 1, TotalDuration = 3000, Flags = 2 },
	},
}

local function named(samples: any, name: string): any
	for _, row in samples.functions do
		if row.name == name then return row end
	end
	return error(`no {name}`)
end

Spec["own time, time with calls, recursion and the caller of an engine call"] = function()
	local samples = Samples.Read(DOCUMENTED, 1000)
	local update = named(samples, "update")
	assert(update.ownMs == 3 and update.totalMs == 7, `{update.ownMs} {update.totalMs}`)
	assert(named(samples, "(anonymous)").line == 9 and named(samples, "(anonymous)").ownMs == 1)
	local cast = named(samples, "WorldRoot.Raycast")
	assert(cast.ownMs == 3 and cast.script == nil and cast.caller == "(anonymous) ServerScriptService.Shop:9", cast.caller)
	assert(samples.windowMs == 500 and samples.everyMs == 1)
end

Spec["own time that ran for a picture is told apart from the same function's in Heartbeat"] = function()
	for phase, drawnMs in { PreRender = 2, RenderStepped = 2, ["RunService.BindToRenderStep"] = 2, PreSimulation = 0 } do
		local samples = Samples.Read({
			Categories = { { Name = "Heartbeat", NodeId = 1 }, { Name = phase, NodeId = 2 } },
			Nodes = {
				{ TotalDuration = 5000, FunctionIds = { 1 }, NodeIds = { 3 } },
				{ TotalDuration = 2000, FunctionIds = { 1 }, NodeIds = { 4 } },
				{ TotalDuration = 5000 },
				{ TotalDuration = 2000 },
			},
			Functions = { { Source = "S.Hud", Name = "update", Line = 4 } },
		}, 1000)
		local update = named(samples, "update")
		assert(update.ownMs == 7 and update.drawnMs == drawnMs, `{phase}: {update.drawnMs} of {update.ownMs}`)
	end
end

Spec["plugins' time is said, and kept out of the game's"] = function()
	local samples = Samples.Read(DOCUMENTED, 1000)
	assert(samples.pluginMs == 3 and samples.luauMs == 7 and #samples.functions == 3)
	assert(string.find(Samples.Render(samples), "7.0ms of Luau in 500ms, plugins' 3.0ms left out", 1, true))
end

Spec["what doesn't fit in the list is still added up"] = function()
	local text = Samples.Render(Samples.Read(DOCUMENTED, 1000), 1)
	assert(string.find(text, "4.0ms  in 2 more", 1, true), text)
end

Spec["a layout Tart doesn't know is a problem, not an empty profile"] = function()
	local text = Samples.Render(Samples.Read(serde.decode("json", '{"Version":3}'), 1000))
	assert(string.find(text, "not sampled", 1, true), text)
end

return Spec
