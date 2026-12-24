--!strict

local LibCache = require("../src/plugin/Exec/LibCache")

local Spec = {}

local function expectContains(text: any, expected: string)
	assert(type(text) == "string" and string.find(text, expected, 1, true), `expected {expected} in: {text}`)
end

Spec["mentioned libraries come dependencies first, by whole word, cycles included"] = function()
	local names = LibCache.Mentioned("local kit = gizmo.lib.Kit", {
		Kit = "return gizmo.lib.Zed",
		Zed = "return gizmo.lib.Kit",
		Ki = "",
		Other = "",
	})
	assert(table.concat(names, ",") == "Zed,Kit", table.concat(names, ","))
end

Spec["libraries that need each other fail with a reason"] = function()
	local cache
	cache = LibCache.new(function(name: string): any
		return cache.Table[if name == "A" then "B" else "A"]
	end)
	cache.Set("A", "1", "")
	cache.Set("B", "1", "")
	local ok, problem = pcall(function()
		return cache.Table.A
	end)
	assert(not ok)
	expectContains(problem, "lib A is still loading, or needs itself")
end

Spec["a library that failed to preload isn't run again to report it"] = function()
	local loads = 0
	local cache = LibCache.new(function(): any
		loads += 1
		error(`failure {loads}`, 0)
	end)
	cache.Set("Kit", "1", "")
	cache.Preload({ "Kit" })
	local _, problem = pcall(function()
		return cache.Table.Kit
	end)
	assert(problem == "lib Kit: failure 1" and loads == 1, tostring(problem))
	cache.Preload({ "Kit" })
	assert(loads == 2, "the next call should try again")
end

Spec["unloading keeps the source, so a library comes back"] = function()
	local loads = 0
	local cache = LibCache.new(function(): any
		loads += 1
		return { count = loads }
	end)
	cache.Set("Kit", "1", "")
	assert(cache.Table.Kit.count == 1 and cache.Table.Kit.count == 1)
	cache.Unload()
	assert(cache.Table.Kit.count == 2)
end

return Spec
