--!strict

-- Code sent to a running game, end to end: the plugin's tools on one side, the game's VM on the other.

local fakePlaytest = require("./fakePlaytest")

local task = require("@lune/task")

local Spec = {}

local SHOP = "local Shop = { night = 1, queue = { { total = 9 } } } return Shop"
local LOAD_SHOP = "local Shop = require(game:FindFirstChild('PlayerScripts').Shop) "

local function expectContains(text: any, expected: string)
	assert(type(text) == "string" and string.find(text, expected, 1, true), `expected {expected} in: {text}`)
end

local function run(world: any, code: string, more: { [string]: any }?): any
	local arguments: any = more or {}
	arguments.code = code
	arguments.format = "json"
	arguments._quiet = true
	local reply = world.tool("RunLuau", arguments)
	return reply.structuredContent or reply
end

for side, isServer in { server = true, client = false } do
	Spec[`run_luau on the {side} changes the module the game holds, and leaves nothing to find`] = function()
		local world = fakePlaytest({ isServer = isServer })
		world.module("Shop", SHOP)
		assert(run(world, `{LOAD_SHOP} Shop.night = 5`).ok)
		assert(run(world, `{LOAD_SHOP} return Shop.night`).value == 5)
		assert(run(world, `{LOAD_SHOP} return Shop.night`, { vm = "plugin" }).value == 1, "vm = plugin has its own copy")

		assert(#world.container.children == 2, "only the module and the bridge should be there")
		local bridge = world.container:FindFirstChild("__GIZMO_GameBridge")
		assert(bridge and #bridge.children == 0, "Gizmo's modules or a snippet stayed in the game")
	end
end

Spec["edit mode runs in the plugin, and vm = game says why it can't"] = function()
	local world = fakePlaytest({ isEdit = true })
	assert(run(world, "return 7").value == 7 and #world.container.children == 0)
	expectContains(run(world, "return 1", { vm = "game" }).value, "no game VM in edit mode")
end

Spec["a game snippet has every helper the plugin has"] = function()
	local world = fakePlaytest()
	local names = "local names = {} for name in getmetatable(gizmo).__index do table.insert(names, name) end table.sort(names) return names"
	local inGame, inPlugin = run(world, names).value, run(world, names, { vm = "plugin" }).value
	assert(#inGame > 15 and table.concat(inGame, " ") == table.concat(inPlugin, " "), table.concat(inGame, " "))
end

Spec["what only the plugin may do is forwarded"] = function()
	local world = fakePlaytest()
	world.module("Shop", SHOP)
	assert(run(world, "return select(2, gizmo.Tool('get_logs', { context = 'server' }))").value == "ran get_logs")
	assert(world.bridgeCalls[1].arguments.context == "server")
	expectContains(run(world, "return gizmo.Tool('broken')").value, "the socket is gone")

	local shop = "game:FindFirstChild('PlayerScripts').Shop"
	assert(run(world, `return gizmo.Grep({shop}, 'unsaved')`).value[1] == "2: -- unsaved edit")
	local row = run(world, `return gizmo.Rows(\{ {shop} \}, \{ 'Name', 'lines' \})`).value[1]
	assert(row.Name == "Shop" and row.lines == 2)

	local made = run(world, "return require(gizmo.Make('ModuleScript', { Name = 'New', Source = 'return 3' }, game:FindFirstChild('PlayerScripts')))")
	assert(made.value == 3, tostring(made.value))

	run(world, "gizmo.Render({ Upload = function() end, Recording = function() return { kind = 'png' } end }, 'icon', { upload = true })")
	assert(world.bridgeCalls[2].name == "icon" and world.bridgeCalls[2].userId == 77)
end

Spec["an error only a plugin could avoid names the one thing to change"] = function()
	local world = fakePlaytest()
	expectContains(run(world, "Instance.new('ModuleScript').Source = 'x'").value, 'gizmo.Make("ModuleScript"')
	expectContains(run(world, "game:GetService('StudioService')").value, 'vm = "plugin"')
end

Spec["a postProcess job and odd tables come back whole"] = function()
	local world = fakePlaytest()
	local job = world.tool("RunLuau", { code = "return { postProcess = { kind = 'file', data = 'QQ==' } }", _quiet = true })
	assert(job.postProcess.data == "QQ==")
	local value = run(world, "return { 1, 2, [5] = 'five', name = 'x' }").value
	assert(value["1"] == 1 and value["5"] == "five" and value.name == "x")
end

Spec["a hung snippet gives the call back, and waitUntil says when code never ran"] = function()
	local world = fakePlaytest()
	expectContains(run(world, "while true do task.wait() end", { timeoutSeconds = 1 }).value, "still running")
	expectContains(run(world, "return 1", { timeoutSeconds = 1, waitUntil = "return false" }).value, "Code did not run")
	assert(run(world, "return gizmo.state.n", {
		waitUntil = "gizmo.state.n = (gizmo.state.n or 0) + 1 return gizmo.state.n >= 3",
	}).value == 3)
end

Spec["libraries reach the game once, update by hash, keep their state, and fail alone"] = function()
	local world = fakePlaytest()
	local function ship(hash: string, source: string): any
		return { Kit = { hash = hash, source = source }, Bad = { hash = "1", source = "error('boom')" } }
	end
	assert(run(world, "gizmo.lib.Kit.n += 1 return gizmo.lib.Kit.n", { _libs = ship("1", "return { n = 1 }") }).value == 2)
	assert(run(world, "return gizmo.lib.Kit.n").value == 2)
	assert(run(world, "return gizmo.lib.Kit.n", { _libs = ship("2", "return { n = 10 }") }).value == 10)
	expectContains(run(world, "return gizmo.lib.Bad").value, "boom")
	assert(run(world, "return gizmo.lib.Kit", { _libsDeleted = { "Kit" } }).value == nil)
end

Spec["gizmo.Game reads the live module from either VM"] = function()
	local world = fakePlaytest()
	world.module("Shop", SHOP)
	for _, vm in { "plugin", "game" } do
		assert(run(world, "return select(3, gizmo.Game.Require('PlayerScripts.Shop', 'queue.1.total'))", { vm = vm }).value == 9)
		assert(run(world, "return select(3, gizmo.Game.Run('return 4'))", { vm = vm }).value == 4)
		assert(run(world, "return select(2, gizmo.Game.Require('PlayerScripts.Gone'))", { vm = vm }).value == "nothing at PlayerScripts.Gone")
	end
end

Spec["a module that can't load in the game says so"] = function()
	local world = fakePlaytest()
	world.plugin("Exec/GameVm")
	world.breakGame()
	expectContains(run(world, "return 1").value, "couldn't load in the game's VM")
end

local function timeline(world: any, events: { any }, more: { [string]: any }?): any
	local arguments: any = more or {}
	arguments.events = events
	arguments.origin = "server"
	return world.tool("TimelinePart", arguments)
end

Spec["timeline events share the game's modules, and ctx goes both ways"] = function()
	local world = fakePlaytest()
	world.module("Shop", SHOP)
	world.tool("TimelinePart", { events = {} })
	world.hear("price", 12)
	local reply = timeline(world, {
		{ at = 0, blocking = true, code = `{LOAD_SHOP} Shop.night = ctx.price ctx.seen = \{ ctx.price, gizmo.Count ~= nil \} ctx.n = 1 ctx.n = ctx.n + 1` },
		{ at = 0, blocking = true, code = "ctx:Note(`n is {ctx:Await('n')}`)" },
	})
	assert(not reply.isError, reply.content[1].text)
	assert(world.ctx.seen[1] == 12 and world.ctx.seen[2] == true and world.ctx.n == 2)
	assert(world.notes[1] == "[server] n is 2", world.notes[1])
	timeline(world, { { at = 0, blocking = true, code = "ctx.last = 'written'" } })
	assert(world.ctx.last == "written", "the part answered before its last write arrived")
	world.hear(nil)
	timeline(world, { { at = 0, blocking = true, code = "ctx.kept = ctx.n ~= nil" } })
	assert(world.ctx.kept == false, "a new run saw the last one's ctx")
	assert(run(world, `{LOAD_SHOP} return Shop.night`).value == 12)
end

Spec["a value another context writes mid-run is readable without Await"] = function()
	local world = fakePlaytest()
	world.tool("TimelinePart", { events = {} })
	world.hear("stale", 1)
	world.hear(nil)
	task.delay(0.05, world.hear, "door", "open")
	timeline(world, { { at = 0.15, blocking = true, code = "ctx.seen = `{ctx.stale} {ctx.door}`" } })
	assert(world.ctx.seen == "nil open", tostring(world.ctx.seen))
end

Spec["a client event presses real keys and lets go of them"] = function()
	local world = fakePlaytest({ isServer = false })
	timeline(world, { { at = 0, blocking = true, code = "input:Hold('W')" } })
	assert(table.concat(world.notes, ",") == "key W true,key W false", table.concat(world.notes, ","))
end

Spec["an event that fails or doesn't compile fails the part, and libraries are still acknowledged"] = function()
	local world = fakePlaytest()
	local failed = timeline(world, { { at = 0, blocking = true, label = "pay", code = "error('no money')" } })
	assert(failed.isError)
	expectContains(world.notes[1], "no money")
	local broken = timeline(world, { { at = 0, label = "typo", code = "return +" } }, {
		_libs = { Kit = { hash = "1", source = "return {}" } },
	})
	assert(broken.isError and broken.structuredContent.libsSynced == true)
	expectContains(broken.content[1].text, "typo didn't compile")
	assert(failed.structuredContent == nil)
end

return Spec
