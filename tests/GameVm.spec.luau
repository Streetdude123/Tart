--!strict

local luau = require("@lune/luau")
local serde = require("@lune/serde")
local task = require("@lune/task")

local LibCache = require("../src/plugin/Exec/LibCache")
local Query = require("../src/plugin/Lib/Query")
local Roblox = require("@lune/roblox")
local Serialize = require("../src/plugin/Exec/Serialize")
local loadPlugin = require("./loadPlugin")

local Runner = loadPlugin("Exec/Runner")
local createBridge = loadPlugin("Exec/GameBridge")

local Spec = {}

local function snippet(source: string): any
	local module = Roblox.Instance.new("ModuleScript")
	module.Source = `return function(gizmo) {source}\nend`
	return module
end

local function bridge(libs: { [string]: any }?): any
	return createBridge({
		LibCache = LibCache,
		Query = Query,
		Runner = Runner,
		Serialize = Serialize,
		Load = function(module: any): any
			return luau.load(module.Source, { environment = { task = task } } :: any)()
		end,
		Encode = function(value: any): string
			return serde.encode("json", value)
		end,
		Libs = function(): { [string]: any }
			return libs or {}
		end,
	})
end

local function expectContains(text: any, expected: string)
	assert(type(text) == "string" and string.find(text, expected, 1, true), `expected {expected} in: {text}`)
end

Spec["a sparse mixed table comes back as data"] = function()
	local reply = bridge()(snippet("return { 1, 2, [5] = 'five', name = 'x' }"), { format = "json" })
	assert(reply.ok, reply.text)
	assert(reply.text == nil, "json shouldn't build the text")
	local value = serde.decode("json", reply.data).value
	assert(value["1"] == 1 and value["5"] == "five" and value.name == "x", reply.data)
end

Spec["text skips the data, and no format sends both"] = function()
	local invoke = bridge()
	assert(invoke(snippet("return 1"), { format = "text" }).data == nil)
	local both = invoke(snippet("return 1"))
	assert(both.text == "1" and serde.decode("json", both.data).value == 1)
end

Spec["a yielding snippet stops at its timeout"] = function()
	local reply = bridge()(snippet("while true do task.wait() end"), { timeout = 0.05 })
	assert(not reply.ok)
	expectContains(reply.text, "still running after 0.05s")
end

Spec["waitUntil holds the snippet back, and says when the code never ran"] = function()
	local invoke = bridge()
	local ready = snippet("gizmo.state.polls = (gizmo.state.polls or 0) + 1 return gizmo.state.polls >= 3")
	local reply = invoke(snippet("return gizmo.state.polls"), { timeout = 2, waitUntil = ready })
	assert(reply.ok and reply.text == "3", reply.text)

	local late = invoke(snippet("gizmo.state.ran = true"), { timeout = 0.05, waitUntil = snippet("return false") })
	expectContains(late.text, "Code did not run")
	assert(invoke(snippet("return gizmo.state.ran")).text == "nil")
end

Spec["a broken library only fails the snippet that uses it"] = function()
	local invoke = bridge({
		Bad = { hash = "1", module = snippet("error('boom')") },
		Good = { hash = "1", module = snippet("task.wait() return { value = 7 }") },
	})
	local request = { libs = { "Bad", "Good" } }
	local fine = invoke(snippet("return gizmo.lib.Good.value"), request)
	assert(fine.ok and fine.text == "7", fine.text)
	local broken = invoke(snippet("return gizmo.lib.Bad.value"), request)
	assert(not broken.ok)
	expectContains(broken.text, "lib Bad: ")
	expectContains(broken.text, "boom")
end

Spec["a library loads once, again when its hash changes, and goes when removed"] = function()
	local libs: { [string]: any } = { Kit = { hash = "1", module = snippet("return { version = 1, id = {} }") } }
	local invoke = bridge(libs)
	assert(invoke(snippet("gizmo.state.id = gizmo.lib.Kit.id return gizmo.lib.Kit.version")).text == "1")
	assert(invoke(snippet("return gizmo.state.id == gizmo.lib.Kit.id")).text == "true")
	libs.Kit = { hash = "2", module = snippet("return { version = 2 }") }
	assert(invoke(snippet("return gizmo.lib.Kit.version")).text == "2")
	libs.Kit = nil
	assert(invoke(snippet("return gizmo.lib.Kit")).text == "nil")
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
