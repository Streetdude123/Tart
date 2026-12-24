--!strict

local task = require("@lune/task")

local Debugger = require("./sim/Debugger")
local loadPlugin = require("./loadPlugin")

local Spec = {}

local SCRIPT = "ServerScriptService.Shop"
local CODE = "local hp, who = 7, 'bob'\nlocal gone = find(who)\nprint(gone.Name .. hp)\nerror('boom')\nlocal left = config.items.sword\nraise('x')"

local enums = setmetatable({}, { __index = function(): any
	return setmetatable({}, { __index = function(_: any, key: string): string return key end })
end })

local serialize = { Clip = function(text: string, most: number): string return string.sub(text, 1, most) end }

local function signal(): any
	local listeners: { [any]: any } = {}
	return {
		Connect = function(_: any, fn: any): any
			local key = {}
			listeners[key] = fn
			return { Disconnect = function() listeners[key] = nil end }
		end,
		fire = function(...: any)
			for _, fn in table.clone(listeners) do fn(...) end
		end,
	}
end

-- One DataModel with the plugin in it, or without yet.
local function dataModel(shared: any, players: number?): any
	local debugger = Debugger.new(shared)
	local messages = signal()
	local joined = signal()
	local services: any = {
		ScriptDebuggerService = debugger.service,
		LogService = { MessageOut = messages },
		Players = { PlayerAdded = joined, GetPlayers = function(): { any } return table.create(players or 0, {}) end },
	}
	local globals = { game = { GetService = function(_: any, name: string): any return services[name] end }, Enum = enums }
	local Buffer = loadPlugin("Log/Buffer", { globals = globals })
	Buffer.Start()
	local Locals = loadPlugin("Playtest/Locals", { modules = { Serialize = serialize }, globals = globals })
	local path = {
		Resolve = function(path: string): any
			return if path == SCRIPT then { Source = CODE, IsA = function(): boolean return true end } else nil
		end,
	}
	local Crashes = loadPlugin("Playtest/Crashes", { modules = { Buffer = Buffer, Locals = Locals, Path = path }, globals = globals })
	local self = { debugger = debugger, joined = joined, Buffer = Buffer, Crashes = Crashes }
	function self.log(text: string)
		messages.fire(text, "MessageError", nil)
	end
	function self.throw(text: string, line: number, variables: { any }, isHandled: boolean?)
		debugger.throw(text, { { ScriptPath = SCRIPT, Line = line, Variables = variables } }, isHandled == true, function() self.log(text) end)
	end
	function self.lines(): { string? }
		local lines: { string? } = {}
		for index, entry in (Buffer.Since(0)) do
			lines[index] = entry.locals or "-"
		end
		return lines
	end
	return self
end

local function variable(name: string, value: any, kind: string?, more: any?): any
	local made: any = { Name = name, Value = tostring(value), Type = kind or type(value) }
	for key, item in more or ({} :: any) do made[key] = item end
	return made
end

local function watched(): (any, any)
	local shared = Debugger.Shared()
	local model = dataModel(shared, 1)
	model.Crashes.Watch(1)
	assert(shared.mode == "Unhandled")
	return model, shared
end

Spec["an unhandled error is logged with its variables, those on its line first, and only once"] = function()
	local model = watched()
	local variables = { variable("other", 1), variable("hp", 7), variable("who", "bob"), variable("gone", nil), variable("late", nil), variable("find", "function", "function"), variable("game", "game", "Instance", { Scope = "Global" }) }
	for _ = 1, 3 do
		model.throw("ServerScriptService.Shop:3: attempt to index nil with 'Name'", 3, variables)
	end
	local lines = table.concat(model.lines() :: any, "|")
	assert(lines == 'locals: hp = 7, gone = nil, other = 1, who = "bob"|-|-', lines)
	assert(not model.debugger.isHeld)
end

Spec["nil is left out where it may only mean the variable is no longer used"] = function()
	local model = watched()
	model.throw("boom", 4, { variable("hp", nil), variable("who", nil) })
	assert(model.lines()[1] == "-")
end

Spec["a table on the line shows one level, and none of its own tables"] = function()
	local model = watched()
	local heard: string? = nil
	model.Buffer.heard = function(entry: any) heard = entry.locals end
	model.throw("attempt to index nil with 'sword'", 5, { variable("config", "table: 0x1", "table", { Children = { variable("price", 3), variable("deep", "table: 0x2", "table"), variable("apiToken", "abc") } }) })
	assert(heard == model.lines()[1], "who hears of errors as they come got no variables")
	assert(model.lines()[1] == "locals: config = {price = 3, apiToken = <hidden>, …}", model.lines()[1])
end

Spec["no key is shown whole, whatever it's called, and a long text is cut"] = function()
	local model = watched()
	local key = "sk9f8a7b6c5d4e3f2a1b0c"
	model.throw("boom", 4, { variable("password", "hunter2"), variable("header", `Bearer {key}`), variable("id", key), variable("note", string.rep("ab ", 30)) })
	local line = model.lines()[1] :: string
	assert(line == `locals: password = <hidden>, header = "Bearer sk9f…", id = "sk9f…", note = "{string.sub(string.rep("ab ", 30), 1, 40)}…"`, line)
end

Spec["a function that only raises gives way to its caller"] = function()
	local model = watched()
	model.debugger.throw("no such item: x", {
		{ ScriptPath = "", Line = 0, Variables = {} },
		{ ScriptPath = SCRIPT, Line = 4, Variables = {} },
		{ ScriptPath = SCRIPT, Line = 6, Variables = { variable("hp", 7) } },
	}, false, function() model.log("no such item: x") end)
	assert(model.lines()[1] == "locals at ServerScriptService.Shop:6: hp = 7", model.lines()[1])
end

Spec["an error Studio logs before it stops still gets its variables"] = function()
	local model = watched()
	model.log("Shop:4: boom")
	model.debugger.throw("boom", { { ScriptPath = SCRIPT, Line = 4, Variables = { variable("hp", 7) } } }, false, function() end)
	assert(model.lines()[1] == "locals: hp = 7")
end

Spec["an error under pcall stops nothing, and one from a plugin shows nothing"] = function()
	local model = watched()
	model.throw("caught", 4, { variable("hp", 7) }, true)
	assert(model.debugger.stops == 0)
	model.debugger.throw("ours", { { ScriptPath = "cloud_1.Tart", Line = 4, Variables = { variable("hp", 7) } } }, false, function() model.log("ours") end)
	assert(model.lines()[1] == "-")
end

Spec["errors every frame stop costing after 20, and distinct ones after 5"] = function()
	local model, shared = watched()
	for _ = 1, 50 do
		model.throw("boom", 4, {})
	end
	assert(model.debugger.stops == 20 and shared.mode == "Never", tostring(model.debugger.stops))
	model, shared = watched()
	for index = 1, 9 do
		model.throw(`boom {index}`, 4, {})
	end
	assert(model.debugger.stops == 5 and shared.mode == "Never")
end

Spec["someone who joins later turns it off before their first error"] = function()
	local model, shared = watched()
	model.joined.fire({})
	local late = dataModel(shared)
	late.throw("boom", 4, {})
	assert(shared.mode == "Never" and not late.debugger.isHeld)
	-- Already there when the server is told of fewer.
	local crowded = dataModel(Debugger.Shared(), 2)
	crowded.Crashes.Watch(1)
	crowded.throw("boom", 4, {})
	assert(crowded.debugger.stops == 0)
end

Spec["the person's breakpoint holds the game for them, and theirs alone from then on"] = function()
	local model, shared = watched()
	local frames = { { ScriptPath = SCRIPT, Line = 3, Variables = {} } }
	model.debugger.hit(frames, function() end)
	assert(model.debugger.isHeld and model.debugger.reason() == "Step" and shared.mode == "Never")
	model.debugger.resume()
	model.debugger.hit(frames, function() end)
	assert(model.debugger.isHeld and model.debugger.reason() == "Breakpoint")
end

Spec["the person's Pause button still pauses"] = function()
	local model = watched()
	model.debugger.service:Pause()
	task.wait()
	task.wait()
	assert(model.debugger.isHeld and model.debugger.reason() == "Pause")
end

Spec["once it's over the debugger is as it was"] = function()
	local model, shared = watched()
	model.Crashes.Stop()
	assert(shared.mode == "Never")
	shared.mode = "Unhandled"
	model.throw("boom", 4, {})
	assert(model.debugger.isHeld, "someone still listens")
end

return Spec
