--!strict

local loadPlugin = require("./loadPlugin")

local Spec = {}

local function load(given: any?): any
	local signal = { Connect = function(): any return { Disconnect = function() end } end, Wait = function() end }
	local service: any = setmetatable({ Heartbeat = signal }, { __index = function(): any return {} end })
	local modules: any = {}
	for _, name in { "Bridge", "Failure", "GameVm", "Sampler", "Samples", "Snippet" } do
		modules[name] = {}
	end
	for name, module in given or {} do
		modules[name] = module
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

Spec["a capture without frames still lists the functions the script profiler named"] = function()
	local Profile = load({
		Sampler = { Start = function() end, Stop = function() end, Read = function(): any return {} end },
		Samples = { Render = function(): string return "Buoys.sway 40%" end },
		Scope = { Owe = function(run: () -> ()): () -> () return run end, Wait = function() end },
	})
	local control = setmetatable({ CaptureToBufferSync = function(): buffer return buffer.create(1) end }, { __index = function(): any return function() end end })
	local session = {
		IsValid = function(): boolean return true end,
		Dispose = function() end,
		FetchGlobalDesc = function(): any return { TickToMsCpu = 1 } end,
		GetFrameIdMin = function(): number return 0 end,
		GetFrameIdMax = function(): number return 0 end,
	}
	function Profile.LibMP(): any
		return { Control = control, Session = { OpenFromBuffer = function(): any return session end } }
	end
	local text = Profile.Observe(1, { dump = true })
	assert(string.find(text, "Buoys.sway 40%", 1, true) and string.find(text, "recorded no frames", 1, true), text)
	assert(Profile.LastBuffer == nil, "it offers a capture that holds nothing")
end

Spec["a profiler that refuses says why in the profile, and the load still ran"] = function()
	local modules: any = {
		Samples = loadPlugin("Lib/Samples"),
		Scope = { Owe = function(run: () -> ()): () -> () return run end },
	}
	modules.Sampler = loadPlugin("Lib/Sampler", { modules = { Host = {}, Samples = modules.Samples }, globals = { game = { GetService = function(): any
		return {
			IsServer = function(): boolean return true end,
			ServerStart = function() error("the script profiler is already running", 0) end,
		}
	end } } })
	local Profile = load(modules)
	function Profile.LibMP(): (any, string) return nil, "no LibMP" end
	local ran = false
	Profile.Capture(8, function() ran = true end)
	local text = modules.Samples.Render(Profile.LastSamples)
	assert(ran and string.find(text, "the script profiler is already running", 1, true), text)
end

return Spec
