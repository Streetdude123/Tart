--!strict

-- Counting and timing with breakpoints. The stand-in debugger copies what check-marks.luau measures: a
-- breakpoint keeps its condition, replaces an earlier one on its line, and slides off a line without code.

local task = require("@lune/task")

local fakePlaytest = require("./fakePlaytest")
local loadPlugin = require("./loadPlugin")

local Spec = {}

local MarkLines = loadPlugin("Lib/MarkLines", { modules = { LuauScan = loadPlugin("Lib/LuauScan", { modules = { LuauLexer = loadPlugin("Lib/LuauLexer") } }) } })

local SHOP = [[
local Shop = {}
local function price(item)
	local cost = item * 2
	return cost
end
function Shop.Sell(items)
	for _, item in items do
		price(item)
	end
	local done = true
	return done
end
Shop.Quick = function() return 1 end
return Shop
]]

local function expectContains(text: any, expected: string)
	assert(type(text) == "string" and string.find(text, expected, 1, true), `expected {expected} in: {text}`)
end

Spec["a function is counted on its first line, and one that shares its line says why not"] = function()
	local price, sell, quick = table.unpack(MarkLines.Functions(SHOP))
	assert(price.name == "price" and price.line == 2 and price.at == 3)
	assert(sell.name == "Shop.Sell" and sell.at == 7)
	assert(quick.at == nil and quick.why == "it shares a line with other code")
end

Spec["a function that starts with a while loop isn't counted, since each pass would"] = function()
	local entry = MarkLines.Functions("local function run()\n\twhile true do\n\t\tstep()\n\tend\nend")[1]
	assert(entry.at == nil and entry.why == "it starts with a loop")
end

Spec["a line holding a whole function isn't marked, since that function's calls would count"] = function()
	local entry = MarkLines.Functions("local function f(list)\n\tsort(list, function(a) return a end)\nend")[1]
	assert(entry.at == nil and entry.why == "it shares a line with other code")
end

Spec["a range runs from its first line to the one after it"] = function()
	local range = MarkLines.Section(SHOP, 7, 9)
	assert(range.from == 7 and range.stop == 10 and range.returnsAt == nil)
end

Spec["a range that can't be timed says why"] = function()
	local cases = {
		{ 8, 8, "inside the loop on lines 7-9" },
		{ 7, 8, "inside the loop on line 7" },
		{ 14, 15, "nothing runs after it" },
	}
	for _, case in cases do
		local range, why = MarkLines.Section(SHOP, case[1], case[2])
		assert(range == nil, `lines {case[1]}-{case[2]} were accepted`)
		expectContains(why, case[3] :: string)
	end
end

Spec["a range that can return early says so"] = function()
	local range = MarkLines.Section("local function f(x)\n\tif x then\n\t\treturn\n\tend\n\tg()\n\th()\nend", 2, 5)
	assert(range.stop == 6 and range.returnsAt == 3)
end

type Break = { Line: number, Condition: string, ContinueExecution: boolean }

local function profile(arguments: any, play: (world: any, hit: (line: number) -> ()) -> (), source: string?, isWatched: boolean?, cancelAfter: number?): (string, any, { [number]: boolean })
	local ever: { [number]: boolean } = {}
	local set: { [number]: Break } = {}
	local most = 0
	local world: any
	local requested: ((player: any, json: string) -> ())? = nil
	world = fakePlaytest({
		pluginServices = {
			ScriptDebuggerService = {
				AddBreakpoint = function(_: any, _: any, wanted: Break): any
					set[wanted.Line] = wanted
					ever[wanted.Line] = true
					local count = 0
					for _ in set do
						count += 1
					end
					most = math.max(most, count)
					return { Verified = true, Line = wanted.Line }
				end,
				RemoveBreakpoint = function(_: any, _: any, line: number)
					set[line] = nil
				end,
			},
			ScriptProfilerService = {
				ServerStart = function() end,
				ServerStop = function() end,
				ServerRequestData = function()
					task.defer(requested :: any, nil, [[{"Version":2,"SessionStartTime":0,"SessionEndTime":100,
						"Categories":[{"Name":"Heartbeat","NodeId":1}],
						"Nodes":[{"TotalDuration":6000,"FunctionIds":[1],"NodeIds":[2]},{"TotalDuration":6000}],
						"Functions":[{"Source":"Shop","Name":"price","Line":2,"TotalDuration":6000}]}]])
				end,
				OnNewData = {
					Connect = function(_: any, listen: any): any
						requested = listen
						return { Disconnect = function() end }
					end,
				},
			},
		},
	})
	local shop = world.module("Shop", source or SHOP)
	if isWatched then world.inGame("_G.__GIZMO_Invokes = { calls = {}, total = 0, covered = {}, unseen = {} }") end
	task.delay(0.1, play, world, function(line: number)
		local breakpoint = set[line]
		assert(breakpoint and breakpoint.ContinueExecution, `nothing is set on line {line}`)
		assert(not world.inGame(`return {breakpoint.Condition}`), "a true condition would stop the game")
	end)
	arguments.observe = { seconds = if cancelAfter then 30 else 0.4 }
	local Deadline = world.plugin("Exec/Deadline")
	local deadline = Deadline.In(nil)
	if cancelAfter then task.delay(cancelAfter, Deadline.Cancel, deadline) end
	local reply = world.tool("ProfileScripts", arguments, deadline)
	assert(most > 0, `no breakpoint was set: {reply.content[1].text}`)
	assert(next(set) == nil, "breakpoints were left in the game")
	assert(shop.Source == (source or SHOP), "the script was changed")
	return reply.content[1].text, reply, ever
end

Spec["a cancelled profile ends early, and its breakpoints go"] = function()
	local startedAt = os.clock()
	local body = profile({ autoSections = { "ServerScriptService.Shop" }, targets = { { label = "never", setup = "return print" } } }, function() end, nil, nil, 0.2)
	expectContains(body, "never and what follows didn't run")
	assert(os.clock() - startedAt < 5)
end

Spec["autoSections joins counted calls with sampled time and names what never ran"] = function()
	local body = profile({ autoSections = { "ServerScriptService.Shop" } }, function(_, hit)
		for _ = 1, 3 do
			hit(3)
		end
	end)
	expectContains(body, "3  6.0  6.0  2.000  price:2")
	expectContains(body, "never called: Shop.Sell:6")
	expectContains(body, "no sample caught them: (anonymous):13")
end

Spec["a line that watches RemoteFunction calls is left alone, and the rest is still counted"] = function()
	local source = "local remote = script.Remote\nremote.OnServerInvoke = function(player, item)\n\tlocal cost = item.cost\n\treturn cost\nend\n"
		.. "local function sell()\n\tremote:Destroy()\nend\nsell()\n"
	for _, isWatched in { true, false } do
		local body, _, set = profile({ autoSections = { "ServerScriptService.Shop" } }, function() end, source, isWatched)
		assert((set[3] == nil) == isWatched and set[7] ~= nil, `watched {isWatched}: line 3 was {if set[3] then "set" else "left"}`)
		assert((string.find(body, "Remotes.Report has it", 1, true) ~= nil) == isWatched, body)
	end
end

Spec["sections are timed, and a run that never reaches the end is counted apart"] = function()
	local section = { script = "ServerScriptService.Shop", fromLine = 7, toLine = 9, label = "loop" }
	local body = profile({ sections = { section } }, function(_, hit)
		hit(7)
		hit(10)
		hit(7)
	end)
	expectContains(body, "loop: 1 runs, total ")
	expectContains(body, "1 more yielded or errored before the end")
end

Spec["a script that isn't there is an error before anything is set"] = function()
	local world = fakePlaytest()
	local reply = world.tool("ProfileScripts", { observe = {}, autoSections = { "ServerScriptService.Nope" } })
	assert(reply.isError)
	expectContains(reply.content[1].text, 'no instance at "ServerScriptService.Nope"')
end

return Spec
