--!strict

local task = require("@lune/task")

local loadPlugin = require("./loadPlugin")

local Deadline = loadPlugin("Exec/Deadline")
local LibCache = loadPlugin("Exec/LibCache", { modules = { Deadline = Deadline } })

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

-- Libraries as functions of the cache's table; the hash is the function itself.
local function cacheOf(libraries: { [string]: (lib: any) -> any }): any
	local cache: any
	cache = LibCache.new(function(_: string, payload: any): any
		return payload(cache.Table)
	end, tostring)
	for name, payload in libraries do
		cache.Set(name, tostring(payload), payload)
	end
	return cache
end

local function readProblem(cache: any, name: string): string
	local ok, problem = pcall(function()
		return cache.Table[name]
	end)
	assert(not ok, `{name} loaded`)
	return problem
end

local SOON = 0.1

Spec["only libraries that really need each other are a cycle"] = function()
	local cache = cacheOf({
		A = function(lib)
			return lib.B
		end,
		B = function(lib)
			return lib.A
		end,
		Self = function(lib)
			return lib.Self
		end,
	})
	expectContains(readProblem(cache, "A"), "lib A and lib B need each other to load")
	expectContains(readProblem(cache, "Self"), "lib Self needs itself to load")
end

Spec["two calls at once share one load, and neither fails"] = function()
	local loads = 0
	local cache = cacheOf({ Kit = function()
		loads += 1
		task.wait(0.03)
		return { v = 1 }
	end })
	local values = {}
	for index = 1, 2 do
		task.spawn(function()
			cache.Preload({ "Kit" }, Deadline.In(1))
			values[index] = cache.Table.Kit.v
		end)
	end
	task.wait(SOON)
	assert(values[1] == 1 and values[2] == 1 and loads == 1)
end

Spec["a hanging library costs one call its time, then only the snippets that read it"] = function()
	local release = false
	local cache = cacheOf({
		Slow = function()
			while not release do
				task.wait()
			end
			return "ready"
		end,
		User = function(lib)
			return lib.Slow
		end,
	})
	expectContains(cache.Preload({ "Slow" }, Deadline.In(0.05)), "lib Slow was still loading after 0.05s")
	local startedAt = os.clock()
	assert(cache.Preload({ "Slow", "User" }, Deadline.In(5)) == nil and os.clock() - startedAt < 1)
	expectContains(readProblem(cache, "User"), "still loading")

	release = true
	task.wait(SOON)
	assert(cache.Table.Slow == "ready" and cache.Table.User == "ready", "a slow library never became usable")
end

Spec["a cancel stops a load only when no other call waits for it"] = function()
	local loads, ended = 0, 0
	local cache = cacheOf({ Slow = function()
		loads += 1
		loadPlugin("Exec/Scope").Cleanup(function()
			ended += 1
		end)
		task.wait(0.1)
		return loads
	end })
	local function cancelledAfter(seconds: number): any
		local deadline = Deadline.In(nil)
		task.delay(seconds, Deadline.Cancel, deadline)
		return deadline
	end
	local other: any = "waiting"
	task.spawn(function()
		other = cache.Preload({ "Slow" }, Deadline.In(1))
	end)
	expectContains(cache.Preload({ "Slow" }, cancelledAfter(0.03)), "when the call was cancelled")
	task.wait(0.15)
	assert(other == nil and cache.Table.Slow == 1 and ended == 0)

	cache.Unload()
	assert(ended == 1, "what the library registered goes with it")
	cache.Preload({ "Slow" }, cancelledAfter(0.03))
	assert(loads == 2 and ended == 2)
	assert(cache.Preload({ "Slow" }, Deadline.In(1)) == nil and cache.Table.Slow == 3)
end

Spec["a failure is remembered until the library changes or is reset"] = function()
	local loads = 0
	local function broken(): any
		loads += 1
		error("boom", 0)
	end
	local cache = cacheOf({ Kit = broken })
	for _ = 1, 3 do
		assert(cache.Preload({ "Kit" }, Deadline.In(1)) == nil)
		assert(readProblem(cache, "Kit") == "lib Kit: boom")
	end
	cache.Set("Kit", tostring(broken), broken)
	assert(readProblem(cache, "Kit") ~= nil and loads == 1)
	cache.Unload()
	assert(readProblem(cache, "Kit") ~= nil and loads == 2)
	cache.Set("Kit", "new", function()
		return 5
	end)
	assert(cache.Table.Kit == 5)
end

Spec["replacing a library reloads everything built on it"] = function()
	local cache = cacheOf({
		Base = function()
			return { v = 1 }
		end,
		User = function(lib)
			return { base = lib.Base }
		end,
		Top = function(lib)
			return { user = lib.User }
		end,
		Other = function()
			return {}
		end,
	})
	local other = cache.Table.Other
	assert(cache.Table.Top.user.base.v == 1)
	assert(cache.Define("Base", "2", function()
		return { v = 2 }
	end, Deadline.In(1)))
	assert(cache.Table.Top.user.base.v == 2 and cache.Table.Other == other)
end

Spec["a redefinition that fails or hangs leaves the old version working"] = function()
	local cache = cacheOf({ Kit = function()
		return 1
	end })
	local ok, problem = cache.Define("Kit", "2", function()
		error("typo", 0)
	end, Deadline.In(1))
	assert(not ok and problem == "lib Kit: typo" and cache.Table.Kit == 1)
	local hung, why = cache.Define("Kit", "3", function()
		task.wait(5)
	end, Deadline.In(0.05))
	assert(not hung and string.find(why, "still loading", 1, true) and cache.Table.Kit == 1)
end

Spec["a library that returns nothing runs once"] = function()
	local loads = 0
	local cache = cacheOf({ Setup = function(): any
		loads += 1
		return nil
	end })
	assert(cache.Table.Setup == nil and cache.Table.Setup == nil and loads == 1)
end

Spec["gizmo.lib lists every library, loadable or not, and can't be written to"] = function()
	local cache = cacheOf({
		Good = function()
			return 7
		end,
		Bad = function(): any
			error("boom")
		end,
	})
	local seen = {}
	for name, value in cache.Table do
		table.insert(seen, `{name}={value}`)
	end
	assert(table.concat(seen, " ") == "Bad=nil Good=7", table.concat(seen, " "))
	assert(not pcall(function()
		cache.Table.Good = 1
	end))
end

Spec["unloading keeps the source, so a library comes back"] = function()
	local loads = 0
	local cache = cacheOf({ Kit = function(): any
		loads += 1
		return loads
	end })
	assert(cache.Table.Kit == 1 and cache.Table.Kit == 1)
	cache.Unload()
	assert(cache.Table.Kit == 2)
end

return Spec
