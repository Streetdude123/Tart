--!strict

local loadPlugin = require("./loadPlugin")

local Spec = {}

local function load(): any
	local service: any = setmetatable({}, { __index = function(): any return {} end })
	local modules: any = {}
	for _, name in { "Bridge", "Failure", "GameVm", "Sampler", "Samples", "Snippet" } do
		modules[name] = {}
	end
	return loadPlugin("Lib/Profile", { modules = modules, globals = { game = { GetService = function(): any return service end } } })
end

local function outcome(fields: any): any
	local full = { label = "it", calls = 500, errors = 0, seconds = 2, allocatedKbPerCall = 10 }
	for key, value in fields do
		full[key] = value
	end
	return full
end

local function report(perCallMs: number): any
	return {
		frameP95Ms = 5,
		labels = { { name = "::it", count = 500, inclusiveMs = perCallMs * 500, worstFrameMs = perCallMs * 10 } },
	}
end

Spec["code that failed isn't better for having done less"] = function()
	local Compare = load().Compare
	local old = outcome({ report = report(1) })
	local broken = Compare(old, outcome({ calls = 0, allocatedKbPerCall = 0, error = "load failed: no such module" }))
	assert(not broken.better and string.find(broken.text, "no such module", 1, true), broken.text)
	local raising = Compare(old, outcome({ errors = 500, allocatedKbPerCall = 1, report = report(0.1) }))
	assert(not raising.better and string.find(raising.text, "500 of 500 calls errored", 1, true), raising.text)
	assert(Compare(old, outcome({ report = report(0.5) })).better)
end

Spec["a comparison without captures says that time wasn't compared"] = function()
	local delta = load().Compare(outcome({}), outcome({}))
	assert(string.find(delta.text, "time wasn't measured", 1, true) and not string.find(delta.text, "no meaningful change", 1, true), delta.text)
end

return Spec
