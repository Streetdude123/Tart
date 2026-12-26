--!strict

-- tart.Shot and tart.Film from code in a running game, through to what the server is asked to pick up.

local expectContains = require("./expectContains")
local fakePlaytest = require("./fakePlaytest")

local task = require("@lune/task")

local Spec = {}

-- Code of the game's that changes what the player sees, through a global both sides share.
local SHOW = "local show = require(game:FindFirstChild('PlayerScripts').View).show "

local function client(options: { [string]: any }?): any
	local given: any = options or {}
	given.isServer = false
	local world = fakePlaytest(given)
	world.module("View", "local View = {} function View.show(what) View.now = what end return View")
	local function look(): any
		for _, module in world.gameModules do
			if type(module) == "table" and rawget(module, "show") then return module.now end
		end
		return nil
	end
	setmetatable(world, { __index = function(_: any, key: string): any
		return if key == "view" then look() else nil
	end })
	return world
end

-- What the server was given, for the call's sheet.
local function sheetOf(world: any): { frames: { any }, notes: { string } }
	local sheet = { frames = {}, notes = {} }
	for _, message in world.bridgeCalls do
		if message.kind == "picture" then
			table.insert(sheet.frames, message)
		elseif message.kind == "picture_notes" then
			sheet.notes = message.notes
		end
	end
	return sheet
end

local function run(world: any, code: string, more: { [string]: any }?): (any, any)
	local arguments: any = more or {}
	arguments.code = SHOW .. code
	arguments._quiet = true
	return world.tool("RunLuau", arguments)
end

local function shown(world: any): string
	local names = {}
	for _, taken in world.captures.taken do
		table.insert(names, tostring(taken.shown))
	end
	return table.concat(names, " ")
end

Spec["a shot shows the state its code saw, labelled and timed, and the server has it before the call answers"] = function()
	for _, vm in { "game", "plugin" } do
		local world = client()
		local reply = run(world, "task.wait(0.5) show('hit') tart.Shot('at the hit') task.wait(0.2) show('after') tart.Shot(2) return 'done'", if vm == "plugin" then { vm = vm } else nil)
		assert(not reply.isError, reply.content[1].text)
		assert(#world.captures.taken == 2 and #sheetOf(world).frames == 2, `{#world.captures.taken} pictures`)
		if vm == "game" then assert(shown(world) == "hit after", shown(world)) end
		local sheet = sheetOf(world)
		assert(#sheet.notes == 0, table.concat(sheet.notes, "; "))
		assert(sheet.frames[1].name == "at the hit" and sheet.frames[2].name == "2")
		assert(math.abs(sheet.frames[1].at - 0.5) < 0.05, `at {sheet.frames[1].at}`)
		assert(world.captures.Bound() == 0, "the render step is still held")
	end
end

Spec["a call without pictures has no sheet"] = function()
	local world = client()
	run(world, "return 1")
	assert(#world.bridgeCalls == 0)
end

Spec["a ScreenGui that is off in all of a call's pictures is named, once"] = function()
	local world = client()
	world.guis = { { Name = "Hud", Enabled = false }, { Name = "Shop", Enabled = false }, { Name = "Menu", Enabled = true } }
	run(world, "show('start') tart.Shot() task.wait(0.1) tart.Shot()")
	assert(table.concat(sheetOf(world).notes, "; ") == "not shown, as Enabled is false: Hud, Shop", table.concat(sheetOf(world).notes, "; "))
	table.clear(world.bridgeCalls)
	run(world, "show('start') tart.Shot() task.wait(0.1) show('shop') tart.Shot()")
	assert(table.concat(sheetOf(world).notes, "; ") == "not shown, as Enabled is false: Hud", table.concat(sheetOf(world).notes, "; "))
end

Spec["shots Studio can't take one after another wait instead of being lost, and say how late they are"] = function()
	local world = client()
	run(world, "for index = 1, 3 do show(index) tart.Shot(index) tart.Shot('again') task.wait() end")
	assert(world.captures.dropped == 0)
	local sheet = sheetOf(world)
	assert(sheet.frames[1].name == "1, again" and #sheet.notes == 1, table.concat(sheet.notes, "; "))
	expectContains(sheet.notes[1], "shown late")
end

Spec["a film spreads its pictures over its time, the call waits for it, and none are lost"] = function()
	local world = client()
	local reply = run(world, "task.spawn(function() for index = 0, 100 do show(index) task.wait(0.02) end end) tart.Film(1, 5) return 'at once'")
	expectContains(reply.content[1].text, "at once")
	local sheet = sheetOf(world)
	assert(#sheet.frames == 5 and #sheet.notes == 0 and world.captures.dropped == 0, `{#sheet.frames}: {table.concat(sheet.notes, "; ")}`)
	for index, frame in sheet.frames do
		assert(math.abs(frame.at - (index - 1) * 0.25) < 0.05, `{index} at {frame.at}`)
	end
end

Spec["what the code made is there until its film ends, and a film longer than the call's time is cut with the answer kept"] = function()
	local world = client()
	local reply = run(world, "show('up') tart.OnEnd(function() show('down') end) tart.Film(1, 4) return 'kept'")
	expectContains(reply.content[1].text, "kept")
	assert(shown(world) == "up up up up", shown(world))
	world = client()
	run(world, "show('up') tart.OnEnd(function() show('down') end) tart.Shot() error('at once')")
	assert(shown(world) == "up", shown(world))
	world = client()
	local cut = run(world, "tart.Film(9, 10) return 'kept'", { timeoutSeconds = 2 })
	expectContains(cut.content[1].text, "kept")
	assert(#sheetOf(world).frames >= 2, `{#sheetOf(world).frames} pictures`)
end

Spec["a window that draws too slowly for the film gives what it can and says why"] = function()
	local world = client({ heartbeatsPerFrame = 4 })
	run(world, "tart.Film(1, 24)")
	local sheet = sheetOf(world)
	assert(#sheet.frames >= 4 and #sheet.frames <= 6 and world.captures.dropped == 0, `{#sheet.frames} pictures`)
	expectContains(sheet.notes[1], "of 24")
	expectContains(sheet.notes[1], "window in front")
end

Spec["pictures taken before the code failed still come, and its film ends there"] = function()
	local world = client()
	local reply = run(world, "tart.Film(5, 5) task.wait(0.4) show('broken') tart.Shot('last') task.wait(0.1) error('it broke')")
	assert(reply.isError or string.find(reply.content[1].text, "it broke"), reply.content[1].text)
	local sheet = sheetOf(world)
	assert(sheet.frames[2].name == "last")
	expectContains(sheet.notes[1], "the film ended after 0.5s of 5s")
end

Spec["a cancelled call lets go of the view at once"] = function()
	local world = client()
	local deadline = world.plugin("Exec/Deadline").In(nil)
	task.delay(0.3, function() world.plugin("Exec/Deadline").Cancel(deadline) end)
	local started = os.clock()
	world.tool("RunLuau", { code = "tart.Film(9) tart.Shot() while true do task.wait() end", _quiet = true }, deadline)
	assert(os.clock() - started < 1.5, `it took {os.clock() - started}s`)
	task.wait(0.2)
	assert(world.captures.Bound() == 0, "the render step is still held")
end

Spec["a display that is off is said, not waited for by each picture"] = function()
	local world = client({ heartbeatsPerFrame = 0 })
	local started = os.clock()
	run(world, "tart.Shot('a') tart.Film(1)")
	assert(os.clock() - started < 8, `it took {os.clock() - started}s`)
	local sheet = sheetOf(world)
	assert(#sheet.frames == 0 and world.captures.Bound() == 0)
	expectContains(table.concat(sheet.notes, "; "), "isn't drawing")
end

Spec["where there is no view, or no call, it says what to do instead"] = function()
	local server = fakePlaytest()
	expectContains(server.tool("RunLuau", { code = "tart.Shot()", _quiet = true }).content[1].text, "call it on a client")
	local world = client()
	expectContains(run(world, "tart.Film(0)").content[1].text, "how many seconds")
	expectContains(run(world, "tart.Film(1, 99)").content[1].text, "1 to 24 pictures")
	run(world, "for _ = 1, 30 do tart.Shot() task.wait(0.06) end")
	expectContains(table.concat(sheetOf(world).notes, "; "), "6 more weren't taken")
	run(world, "for _ = 1, 20 do tart.Shot() task.wait(0.06) end tart.Film(1, 12)")
	expectContains(table.concat(sheetOf(world).notes, "; "), "8 more weren't taken")
end

Spec["a timeline's pictures are timed from its start"] = function()
	local world = client()
	local reply = world.tool("TimelinePart", {
		duration = 1, origin = "client 1",
		events = { { at = 0.5, label = "one", code = "tart.Shot('mid')" }, { at = 0.9, label = "two", code = "tart.Film(0.6, 3)" } },
	})
	assert(not reply.isError, reply.content[1].text)
	local sheet = sheetOf(world)
	assert(#sheet.frames == 4, `{#sheet.frames} pictures`)
	assert(math.abs(sheet.frames[1].at - 0.5) < 0.05 and math.abs(sheet.frames[4].at - 1.5) < 0.1, `at {sheet.frames[1].at} and {sheet.frames[4].at}`)
end

Spec["a signal's handler counts for the code that is running, and code that outlived its call is told so"] = function()
	local world = client()
	-- A thread of the engine's own, as a handler's is.
	task.delay(0.1, function()
		for _, module in world.gameModules do
			if type(module) == "table" and rawget(module, "shoot") then module.shoot("heard") end
		end
	end)
	run(world, "require(game:FindFirstChild('PlayerScripts').View).shoot = tart.Shot task.wait(0.3)")
	assert(sheetOf(world).frames[1].name == "heard")
	world = client()
	run(world, "task.delay(1, function() local _, why = pcall(tart.Shot) show(why) end)")
	task.wait(1.2)
	expectContains(world.view, "has ended")
end

return Spec
