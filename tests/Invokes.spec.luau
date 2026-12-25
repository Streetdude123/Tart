--!strict

-- Every plan here is compiled and run with its logpoints in place, so a form counts as watched only when a
-- call through it is recorded and the script does what it did before.

local fs = require("@lune/fs")
local luau = require("@lune/luau")
local task = require("@lune/task")

local Game = require("./invokeGame")
local loadPlugin = require("./loadPlugin")

local Spec = {}

local PLAYER = { isInstance = true, Name = "Ada" }

local function double(_: any, amount: number): number
	return amount * 2
end

-- `r` is a RemoteFunction. Returns the call made through whatever handler the script set, and the plan.
local function check(source: string, callback: string?): (any, any)
	local remote = Game.remote("Buy")
	local vm = Game.vm()
	local holder: any = { r = remote, list = { ["c"] = remote }, h = double }
	function holder.WaitForChild()
		error("waited twice")
	end
	function holder.FindFirstChild(): any
		return remote
	end
	local plan = vm.run(source, { r = remote, a = holder, h = double, WAITED = function(): any
		return remote
	end })
	assert(#plan.notWatched == 0, `{source}: {plan.notWatched[1]}`)
	local name = callback or "OnServerInvoke"
	local handler = remote.callbacks[name]
	assert(handler, `no handler was set by: {source}`)
	local answer = if name == "OnServerInvoke" then handler(PLAYER, 21) else handler(nil, 21)
	assert(answer == 42, `{source} answered {answer}`)
	assert(vm.invokes.Covers(remote), `not covered: {source}`)
	local seen = vm.calls()
	assert(#seen == 1, `{#seen} calls recorded: {source}`)
	return seen[1], plan
end

local NAMED: { [string]: string } = {
	name = "r.OnServerInvoke = h",
	["cast in brackets"] = "local x = 1\n;(r :: any).OnServerInvoke = h",
	["path with index"] = 'a.list["c"].OnServerInvoke = a.h',
	["handler with a cast"] = "r.OnServerInvoke = h :: any",
	["string index"] = 'r["OnServerInvoke"] = h',
	["inside a function in a call"] = "pcall(function()\n\tr.OnServerInvoke = h\nend)",
	["after comments and long strings"] = "--[==[ r.OnServerInvoke = 1 ]] ]==] local s = [=[ ]] ]=]\nr.OnServerInvoke = h",
	["set to nil, then again"] = "r.OnServerInvoke = nil\nr.OnServerInvoke = h",
}
for form, source in NAMED do
	Spec[`sees arguments and results of a named handler: {form}`] = function()
		local call = check(source)
		assert(call.from == "Ada" and call.args.n == 1 and call.args[1] == 21 and call.results[1] == 42 and call.duration)
	end
end

local INLINE: { [string]: string } = {
	assigned = "r.OnServerInvoke = function(player, amount: number): number\n\tlocal out = amount * 2\n\treturn out\nend",
	["function statement"] = "function a.r.OnServerInvoke(player, amount)\n\tlocal out = h(player, amount)\n\treturn out\nend",
	["method statement"] = "function r:OnServerInvoke(amount)\n\tlocal out = h(self, amount)\n\treturn out\nend",
	["attributed function"] = "local x = 1\n@native\nfunction r.OnServerInvoke(player, amount)\n\tlocal out = amount * 2\n\treturn out\nend",
	["a field returned"] = "r.OnServerInvoke = function(_player, amount)\n\tlocal out = { n = amount * 2 }\n\treturn out.n\nend",
	["constants declared first"] = "r.OnServerInvoke = function(player, amount)\n\tlocal k = 2\n\tlocal out = amount * k\n\treturn out\nend",
	["attribute on its line"] = "@native function r.OnServerInvoke(player, amount)\n\tlocal out = amount * 2\n\treturn out\nend",
	["task belongs to another function"] = "local function other()\n\tlocal task = 1\nend\nr.OnServerInvoke = function(player, amount)\n\tlocal out = amount * 2\n\treturn out\nend",
	["generic parameters"] = "r.OnServerInvoke = function<T>(player: (T, T) -> T, amount: { [string]: T })\n\tlocal out = (amount :: any) * 2\n\treturn out\nend",
}
for form, source in INLINE do
	Spec[`sees arguments and a plain result of an inline handler: {form}`] = function()
		local call = check(source)
		assert(call.args.n == 1 and call.args[1] == 21, tostring(call.args[1]))
		assert(call.results and call.results[1] == 42 and call.results.n == 1, call.why)
	end
end

Spec["what a handler's remote is found by is looked up again, never waited for again"] = function()
	local remote = Game.remote("Buy")
	local vm, waits = Game.vm(), 0
	local folder = {
		WaitForChild = function(): any
			waits += 1
			return remote
		end,
		FindFirstChild = function(): any
			return remote
		end,
	}
	vm.run('a:WaitForChild("Buy").OnServerInvoke = h', { a = folder, h = double })
	assert(remote.callbacks.OnServerInvoke(PLAYER, 1) == 2 and waits == 1)
	assert(#vm.calls() == 1)
end

Spec["OnClientInvoke has no player"] = function()
	local call = check("r.OnClientInvoke = h", "OnClientInvoke")
	assert(call.from == nil and call.args.n == 2 and call.args[1] == nil and call.args[2] == 21)
end

Spec["a result that would have to be worked out twice isn't, and the reason is given"] = function()
	local remote, count = Game.remote("Buy"), 0
	local vm = Game.vm()
	vm.run("r.OnServerInvoke = function(player, name)\n\tlocal act = name\n\treturn if act then use(act) else 'no'\nend", {
		r = remote,
		use = function(): string
			count += 1
			return "sold"
		end,
	})
	assert(remote.callbacks.OnServerInvoke(PLAYER, "x") == "sold" and count == 1)
	local call = vm.calls()[1]
	assert(call.results == nil and call.args[1] == "x" and call.why == "result not visible: line 3 returns more than names and constants", call.why)
end

Spec["each return says what it can"] = function()
	local remote, vm = Game.remote("Buy"), Game.vm()
	vm.run(
		"r.OnServerInvoke = function(player, kind)\n\tif kind == 1 then\n\t\treturn true, nil\n\tend\n\tif kind == 2 then\n\t\treturn f(kind)\n\tend\n\tif kind == 3 then\n\t\treturn t.gone\n\tend\n\treturn\nend",
		{ r = remote, f = tostring, t = setmetatable({}, { __index = function()
			error("the game's own lookup ran twice")
		end }) }
	)
	local handler = remote.callbacks.OnServerInvoke
	handler(PLAYER, 1)
	handler(PLAYER, 2)
	pcall(handler, PLAYER, 3)
	handler(PLAYER, 4)
	local seen = vm.calls()
	assert(seen[1].results.n == 2 and seen[1].results[1] == true)
	assert(seen[2].results == nil and string.find(seen[2].why, "line 6 returns more", 1, true), seen[2].why)
	assert(seen[3].results == nil and string.find(seen[3].why, "metatable", 1, true), seen[3].why)
	assert(seen[4].results and seen[4].results.n == 0, seen[4].why)
end

Spec["of overlapping calls, a result isn't given to one that may not be its own"] = function()
	local remote, vm = Game.remote("Buy"), Game.vm()
	vm.run("r.OnServerInvoke = function(player, time)\n\ttask.wait(time)\n\treturn time\nend", { r = remote })
	local handler = remote.callbacks.OnServerInvoke
	task.spawn(handler, PLAYER, 0.1)
	task.spawn(handler, PLAYER, 0.01)
	task.wait(0.2)
	handler(PLAYER, 0)
	local seen = vm.calls()
	assert(seen[1].results == nil and seen[2].results == nil and seen[2].among == 2)
	assert(seen[3].results and seen[3].results[1] == 0, "later calls stayed in doubt")
end

Spec["parameters the debugger may not show are marked"] = function()
	local remote, vm = Game.remote("Buy"), Game.vm()
	vm.run("r.OnServerInvoke = function(player, used, unused, ...)\n\tprint2(player, used)\nend", { r = remote, print2 = function() end })
	remote.callbacks.OnServerInvoke(PLAYER, nil, nil, 4)
	local call = vm.calls()[1]
	assert(call.partial and call.hidden[2] and not call.hidden[1] and call.args.n == 2)

	for parameters, isPartial in { ["player, used, ..."] = true, ["player, used, unused"] = true, ["player, used"] = false } do
		vm = Game.vm()
		vm.run(`r.OnServerInvoke = function({parameters})\n\tprint2(player, used)\nend`, { r = remote, print2 = function() end })
		remote.callbacks.OnServerInvoke(PLAYER, 1)
		assert(vm.calls()[1].partial == isPartial, parameters)
	end
end

local LEFT: { [string]: { string } } = {
	["table field"] = { "return { OnServerInvoke = h }", "table field" },
	["name in a variable"] = { 'local key = "OnServerInvoke"\nr[key] = h', "is a string" },
	["handler from a call"] = { "r.OnServerInvoke = wrap(h)", "comes from an expression" },
	["handler from an or"] = { "r.OnServerInvoke = h or h", "comes from an expression" },
	["remote from a call"] = { "get().OnServerInvoke = h", "worked out twice" },
	["in a loop"] = { "for _, v in { r } do\n\tv.OnServerInvoke = h\nend", "in a loop" },
	["mid-line"] = { "local x = 1 r.OnServerInvoke = h", "start the line" },
	["shares its line"] = { "r.OnServerInvoke = h print()", "line to itself" },
	["on one line"] = { "r.OnServerInvoke = function(player, x) return x end", "on one line" },
	["empty body"] = { "r.OnServerInvoke = function()\nend", "nothing to stop at" },
	["body starts with a loop"] = { "r.OnServerInvoke = function(_, x)\n\twhile x do\n\t\tx = nil\n\tend\nend", "starts with a while" },
	["bracketed table key"] = { 'return { ["OnServerInvoke"] = h }', "is a string" },
	["a function of its own named task"] = { "local function task() end\nr.OnServerInvoke = h", "its own task" },
	["task from an outer block"] = { "local task = 1\npcall(function()\n\tr.OnServerInvoke = h\nend)", "its own task" },
	["first line starts a function"] = { "r.OnServerInvoke = function(_, x)\n\tpcall(function() end)\nend", "another function" },
	["its own task"] = { "local task = 1\nr.OnServerInvoke = h", "its own task" },
	["unfinished source"] = { "r.OnServerInvoke = function() return 'x", "" },
}
for form, case in LEFT do
	Spec[`leaves alone and names: {form}`] = function()
		local plan = Game.points.Plan(case[1], "Shop")
		assert(#plan.notWatched >= 1 and plan.onServer == 0, `{#plan.notWatched} {plan.onServer}`)
		assert(string.find(plan.notWatched[1], case[2], 1, true) and string.find(plan.notWatched[1], "^Shop:%d+: "), plan.notWatched[1])
	end
end

Spec["reads, comments, type names and other tables aren't handlers"] = function()
	for _, source in {
		"local x = r.OnServerInvoke",
		"r.OnServerInvoke(1)",
		"-- r.OnServerInvoke = h",
		"local s = 'r.OnServerInvoke = h'",
		"type T = { OnServerInvoke: () -> () }",
		"if r.OnServerInvoke == h then end",
	} do
		local plan = Game.points.Plan(source, "Shop")
		assert(#plan.points == 0 and #plan.notWatched == 0, source)
	end
end

local function install(handler: any): (any, any)
	local remote = Game.remote("Buy")
	local vm = Game.vm()
	vm.run("r.OnServerInvoke = h", { r = remote, h = handler })
	return remote.callbacks.OnServerInvoke, vm
end

Spec["nils survive both ways, trailing ones too"] = function()
	local received = 0
	local handler, vm = install(function(...: any): ...any
		received = select("#", ...)
		return nil, 1, nil, nil
	end)
	local answer = table.pack(handler(PLAYER, nil, "x", nil, nil))
	assert(received == 5 and answer.n == 4 and answer[2] == 1)
	local call = vm.calls()[1]
	assert(call.args.n == 4 and call.args[2] == "x" and call.results.n == 4)
end

Spec["an error reaches the caller as it was, and is recorded"] = function()
	local thrown: any = { code = 5 }
	local handler, vm = install(function(_: any, kind: string)
		if kind == "table" then error(thrown) end
		if kind == "nil" then error(nil) end
		error("no money")
	end)
	local _, text = pcall(handler, PLAYER, "text")
	assert(string.match(text, "no money$") and not string.find(text, "Shop", 1, true), text)
	assert(select(2, pcall(handler, PLAYER, "table")) == thrown)
	local ok, nothing = pcall(handler, PLAYER, "nil")
	assert(not ok and nothing == nil)
	local seen = vm.calls()
	assert(seen[1].error == text and seen[1].trace and seen[1].results == nil)
	assert(seen[2].error.code == 5 and seen[3].failed and seen[3].error == nil)
end

Spec["yields only when the handler does, and a reader hears it end"] = function()
	local handler, vm = install(function(_: any, wait: boolean): string
		if wait then task.wait(0.05) end
		return "done"
	end)
	local finished = false
	task.spawn(function()
		handler(PLAYER, false)
		finished = true
	end)
	assert(finished, "a handler that doesn't yield did")
	task.spawn(handler, PLAYER, true)
	local heard: { any } = {}
	vm.invokes.Connect(function(call: any)
		table.insert(heard, { call = call, ended = call.ended })
	end)
	assert(#heard == 2 and heard[1].ended and not heard[2].ended)
	task.wait(0.15)
	assert(#heard == 3 and heard[3].call == heard[2].call and heard[3].ended and heard[3].call.duration >= 0.04)
	handler(PLAYER, false)
	task.wait()
	assert(#heard == 4, "a call that began and ended together was heard twice")
end

Spec["a record holds what was sent, not what the handler made of it"] = function()
	local sent: any = { count = 1, items = { "a" } }
	sent.self = sent
	local handler, vm = install(function(_: any, order: any)
		order.count = 2
		order.items[1] = "b"
	end)
	handler(PLAYER, sent)
	local call = vm.calls()[1]
	assert(call.args[1].count == 1 and call.args[1].items[1] == "a")
end

Spec["the latest assignment wins, whichever kind it is"] = function()
	local cases: { [string]: any } = {
		["r.OnServerInvoke = h\nr.OnServerInvoke = g"] = "g",
		["r.OnServerInvoke = h\nr.OnServerInvoke = nil"] = "none",
		["r.OnServerInvoke = h\nr.OnServerInvoke = function(_, x)\n\tprint2(x)\n\treturn 'inline'\nend"] = "inline",
		["r.OnServerInvoke = function(_, x)\n\tprint2(x)\n\treturn 'inline'\nend\nr.OnServerInvoke = g"] = "g",
	}
	for source, expected in cases do
		local remote, vm = Game.remote("Buy"), Game.vm()
		vm.run(source, { r = remote, print2 = function() end, h = function(): string
			return "h"
		end, g = function(): string
			return "g"
		end })
		local handler = remote.callbacks.OnServerInvoke
		assert((if handler then handler(PLAYER, 1) else "none") == expected, source)
		assert(vm.invokes.Covers(remote) == (expected ~= "none"), source)
		assert(#vm.calls() == (if handler then 1 else 0), source)
	end
end

Spec["a handler set out of sight keeps every wrapper out of that script"] = function()
	for _, other in { "for _, v in { r } do\n\tv.OnServerInvoke = g\nend", 'r[KEY or "OnServerInvoke"] = g' } do
		local remote, vm = Game.remote("Buy"), Game.vm()
		local function g(): string
			return "g"
		end
		local plan = vm.run(`r.OnServerInvoke = h\n{other}`, { r = remote, h = double, g = g })
		assert(remote.callbacks.OnServerInvoke == g and #plan.notWatched == 2, `{other}: {#plan.notWatched}`)
	end
end

Spec["what isn't a RemoteFunction, or refuses, is left as it was"] = function()
	local vm, mock = Game.vm(), {} :: any
	vm.run("t.OnServerInvoke = h", { t = mock, h = double })
	assert(mock.OnServerInvoke == double and #vm.invokes.Unseen() == 0)
	vm.run("r.OnServerInvoke = h", { r = Game.remote("Buy") })
	assert(vm.invokes.Unseen()[1] == "r at Shop:1")
	local _, problem = pcall(vm.run, "\nt.OnServerInvoke = h", { t = Game.remote("Folder", "Folder"), h = double })
	assert(string.find(problem, "can't be set on Folder", 1, true), problem)
end

Spec["a locked _G costs the recording, not the game"] = function()
	local remote, vm = Game.remote("Buy"), Game.vm()
	vm.run("r.OnServerInvoke = h", { r = remote, h = double, _G = table.freeze({}) })
	assert(remote.callbacks.OnServerInvoke(PLAYER, 2) == 4)
end

Spec["every logpoint leaves only the line the log drops"] = function()
	local remote, vm = Game.remote("Buy"), Game.vm()
	local plan = vm.run("r.OnServerInvoke = function(player, x)\n\tprint2(x)\n\treturn x\nend", { r = remote, print2 = function() end })
	remote.callbacks.OnServerInvoke(PLAYER, 1)
	assert(#vm.log == 3 and #plan.points == 3)
	for _, text in vm.log do
		assert(text == "[own]", tostring(text))
	end
	for _, point in plan.points do
		assert(not string.find(point.message, "[\r\n]"))
	end
end

Spec["calls past the buffer are counted, the newest are kept"] = function()
	local handler, vm = install(double)
	for index = 1, 510 do
		handler(PLAYER, index)
	end
	local seen = vm.calls()
	vm.invokes.Connect(function()
		error("handed over twice")
	end)
	assert(vm.invokes.Lost() == 10 and #seen == 500 and seen[1].args[1] == 11 and seen[500].args[1] == 510)
end

Spec["a newer Tart in the same game takes over, and counts what it can't show"] = function()
	local handler, vm = install(double)
	handler(PLAYER, 1)
	vm.calls()
	handler(PLAYER, 2)
	task.wait()
	local newer = loadPlugin("Lib/Invokes", { globals = vm.environment })
	local heard: { any } = {}
	newer.Connect(function(call: any)
		table.insert(heard, call.args[1])
	end)
	assert(newer.Lost() == 2 and #heard == 0)
	handler(PLAYER, 3)
	task.wait()
	assert(#heard == 1 and heard[1] == 3)
end

local SCRIPT = "r.OnServerInvoke = function(player, x)\n\tprint(x)\nend"

-- InvokeWatch in an edit window: `refuse` is the line Studio won't take, `failure` what the start says.
local function edit(scripts: { any }, options: { refuse: number?, failure: string?, crashes: boolean?, moves: boolean?, hangs: boolean? }): (any, any)
	local studio: any = { set = {}, atStart = 0 }
	local function count(): number
		local total = 0
		for _ in studio.set do
			total += 1
		end
		return total
	end
	studio.count = count
	studio.set = {}
	local debugger = {
		AddBreakpoint = function(_: any, instance: any, point: any): any
			assert(point.ContinueExecution == true and point.LogMessage)
			local line = if options.moves then point.Line + 1 else point.Line
			studio.set[`{instance.name}:{line}`] = true
			return { Verified = point.Line ~= options.refuse, Line = line, Message = "no" }
		end,
		RemoveBreakpoint = function(_: any, instance: any, line: number): boolean
			local was = studio.set[`{instance.name}:{line}`] ~= nil
			studio.set[`{instance.name}:{line}`] = nil
			return was
		end,
	}
	local globals = { game = { GetService = function(_: any, name: string): any
		return if name == "ScriptDebuggerService" then debugger elseif name == "RunService" then { IsEdit = function(): boolean
			return true
		end } else name
	end } }
	studio.Breakpoints = loadPlugin("Playtest/Breakpoints", { globals = globals })
	local watch = loadPlugin("Playtest/InvokeWatch", {
		modules = {
			Breakpoints = studio.Breakpoints,
			InvokePoints = Game.points,
			Query = { Find = function(): any
				return scripts
			end },
			Session = {
				Like = function(launch: any): any return launch end,
				Stop = function() end,
				Refresh = function() end,
				Launch = function(launch: any): any
					studio.launch = launch
					studio.atStart = count()
					if options.crashes then error("Studio is closing") end
					if options.failure then return { open = false, problem = options.failure } end
					if options.hangs then coroutine.yield() end
					studio.limit = loadPlugin("Exec/Scope").Deadline().limit
					return { open = true }
				end,
			},
		},
		globals = globals,
	})
	return watch, studio
end

local function container(name: string, source: string, place: string?, actor: boolean?): any
	return {
		name = name,
		Source = source,
		GetFullName = function(): string
			return name
		end,
		GetActor = function(): any
			return if actor then {} else nil
		end,
		IsA = function(): boolean
			return true
		end,
		IsDescendantOf = function(_: any, other: any): boolean
			return other == place
		end,
	}
end

Spec["a watched start sets its logpoints first and takes them back when the test ends"] = function()
	local watch, studio = edit({
		container("Shop", SCRIPT),
		container("Gui", SCRIPT, "StarterGui"),
		container("Spare", SCRIPT, "ServerStorage"),
		container("Act", SCRIPT, nil, true),
		container("Loader", "require(123456)"),
		container("Plain", "print(1)"),
	}, {})
	studio.set["Shop:2"] = true
	local answer = watch.Playtest(2, { ready = false })
	assert(studio.launch.ready == false and studio.atStart == 2 and studio.launch.players == 2 and studio.count() == 2)
	local first = studio.launch.over
	first()
	assert(studio.count() == 0)
	for _, expected in { "1 OnServerInvoke", "The user's breakpoint(s) at Shop:2 are gone", "Gui: ", "Spare: ", "Act: ", "asset 123456" } do
		assert(string.find(answer, expected, 1, true), `{expected} missing in {answer}`)
	end
	assert(not string.find(answer, "Plain", 1, true))
	assert(not string.find(watch.Playtest(2), "are gone", 1, true))
	first()
	assert(studio.count() == 2, "the end of an earlier test took back a later one's")
end

Spec["a start that fails, or a line Studio refuses, leaves no logpoint behind"] = function()
	local watch, studio = edit({ container("Shop", SCRIPT) }, { failure = "busy" })
	local ok, problem = pcall(watch.Playtest)
	assert(not ok and string.find(problem, "busy", 1, true) and studio.atStart == 2 and studio.count() == 0)

	watch, studio = edit({ container("Shop", SCRIPT) }, { refuse = 2 })
	ok, problem = pcall(watch.Playtest)
	assert(not ok and string.find(problem, "Shop:2: the logpoint couldn't be set", 1, true), problem)
	assert(studio.count() == 0 and studio.atStart == 0)
end

Spec["a caller that gives up doesn't leave logpoints behind"] = function()
	local watch, studio = edit({ container("Shop", SCRIPT) }, {})
	local Scope = loadPlugin("Exec/Scope")
	local caller = task.spawn(function()
		Scope.Adopt(Scope.Root(loadPlugin("Exec/Deadline").In(9), 0))
		watch.Playtest()
	end)
	pcall(task.cancel, caller)
	task.wait(0.05)
	studio.launch.over()
	assert(studio.atStart == 2 and studio.count() == 0)
	assert(studio.limit == 9, "a cancel of the call wouldn't end its wait")
end

Spec["a plugin unloaded before the test is over takes its logpoints back"] = function()
	for _, hangs in { true, false } do
		local watch, studio = edit({ container("Shop", SCRIPT) }, { hangs = hangs })
		task.spawn(watch.Playtest)
		assert(studio.count() == 2)
		loadPlugin("Exec/Scope").CleanAll()
		assert(studio.count() == 0)
	end
end

Spec["both ends of a stop take every breakpoint of ours out before the test ends"] = function()
	local watch, studio = edit({ container("Shop", SCRIPT) }, {})
	watch.Playtest()
	studio.set["Shop:9"] = true
	local before: { number } = {}
	loadPlugin("Playtest/Session", { modules = {
		Breakpoints = studio.Breakpoints,
		Conditions = {},
		Crashes = {},
		Loans = {},
		Bridge = { Test = function(): any
			table.insert(before, studio.count())
			return {}
		end },
	} }).Stop()
	studio.Breakpoints.new().Set(container("Shop", SCRIPT), { Line = 1, LogMessage = "", ContinueExecution = true })
	loadPlugin("Tools/Peer", { modules = { Conditions = {}, DeviceLoan = {}, Lag = {}, Loans = {}, Ready = {}, Steps = {}, Update = {}, Breakpoints = studio.Breakpoints, Errors = { Flush = function() end }, Crashes = { Stop = function() end } }, globals = { game = { GetService = function(): any
		return { EndTest = function()
			table.insert(before, studio.count())
		end }
	end } } }).Run({ action = "stop" })
	assert(before[1] == 1 and before[2] == 1, "the person's own stays and ours go")
	studio.launch.over()
end

Spec["a unicode escape in an interpolated string isn't a hole"] = function()
	assert(#Game.lexer.Lex("`\\u{48}`").tokens == 1 and #Game.lexer.Lex("`{48}`").tokens == 3)
end

Spec["the plugin's own files lex to the text they came from"] = function()
	local count = 0
	local function visit(path: string)
		for _, entry in fs.readDir(path) do
			local child = `{path}/{entry}`
			if fs.isDir(child) then
				visit(child)
				continue
			end
			local source = fs.readFile(child)
			local lexed, problem = Game.lexer.Lex(source)
			assert(lexed, `{child}: {problem}`)
			local cursor = 1
			for _, token in lexed.tokens do
				local gap = string.sub(source, cursor, token.start - 1)
				assert(not string.find(gap, "%S") or string.find(gap, "%-%-"), `{child}:{token.line}: skipped {gap}`)
				cursor = token.stop + 1
			end
			local plan = Game.points.Plan(source, child)
			if #plan.points > 0 then luau.compile(Game.withPoints(source, plan)) end
			count += 1
		end
	end
	visit("src/plugin")
	assert(count > 50)
end

Spec["the first logpoint skips lines that only declare constants, typed or not"] = function()
	local cases: { [string]: number } = {
		["local k = 2"] = 3,
		["local k: number = 2"] = 3,
		["local k: number"] = 3,
		["local a, b = 1, 2"] = 2,
		["local k = x"] = 2,
	}
	for declaration, line in cases do
		local plan = Game.points.Plan(`r.OnServerInvoke = function(player, x)\n\t{declaration}\n\tuse(x)\nend`, "Shop")
		assert(#plan.notWatched == 0, plan.notWatched[1])
		local first = math.huge
		for _, point in plan.points do
			if point.line > 1 then first = math.min(first, point.line) end
		end
		assert(first == line, `{declaration}: line {first}`)
	end
end

Spec["a start that raises takes its logpoints back too, and a finished one never takes back anyone else's"] = function()
	local watch, studio = edit({ container("Shop", SCRIPT) }, { crashes = true })
	local ok, problem = pcall(watch.Playtest)
	assert(not ok and string.find(problem, "Studio is closing", 1, true) and studio.atStart == 2 and studio.count() == 0, problem)

	watch, studio = edit({ container("Shop", SCRIPT) }, {})
	watch.Playtest()
	studio.launch.over()
	studio.set["Shop:2"] = true
	watch.Remove()
	assert(studio.count() == 1, "a breakpoint the user set afterwards was taken away")
end

Spec["a logpoint Studio moved is taken back, and every script left out is named"] = function()
	local watch, studio = edit({ container("Shop", SCRIPT) }, { moves = true })
	local ok, problem = pcall(watch.Playtest)
	assert(not ok and string.find(problem, "Shop:1: .*Studio moved it to line 2"), problem)
	assert(studio.count() == 0)

	local locked = container("Locked", "")
	locked.Source = nil
	setmetatable(locked, { __index = function()
		error("no access")
	end })
	watch = edit({ container("Shop", SCRIPT), container("Table", "return { OnServerInvoke = h }"), locked }, {})
	local answer = watch.Playtest()
	assert(string.find(answer, "Table:1: ", 1, true) and string.find(answer, "Locked: its source can't be read", 1, true), answer)
end

return Spec
