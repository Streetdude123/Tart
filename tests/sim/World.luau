--!strict

-- What the game itself is made of in one simulated DataModel: the fixture's scripts, its remotes, its players and their
-- fingers. Only a window that has the live fixture open gets scripts.

local fs = require("@lune/fs")
local roblox: any = require("@lune/roblox")
local task = require("@lune/task")

local DataModel = require("./DataModel")
local Debugger = require("./Debugger")
local History = require("./History")
local PluginLinks = require("./PluginLinks")
local Scripts = require("./Scripts")
local broken = require("./broken")

local World = {}

local CONTAINERS = { "ReplicatedFirst", "ReplicatedStorage", "ServerScriptService", "ServerStorage", "StarterGui", "StarterPack", "StarterPlayer" }
local LONG_PRESS_SECONDS = 0.5

-- What the fixture's client script does to its remotes.
local CLIENT = [[
local remotes = game:GetService("ReplicatedStorage").Remotes
local round = 0
while true do
	round += 1
	remotes.Named:InvokeServer(round)
	remotes.Anonymous:InvokeServer("hello")
	task.wait(0.2)
end
]]

-- The edit place of one window.
function World.place(root: string, isFixture: boolean): any
	local place = Scripts.new("DataModel", "game")
	for _, name in CONTAINERS do
		Scripts.new(name, name, place)
	end
	if not isFixture then return place end
	local function add(parent: any, className: string, path: string)
		local name = string.match(path, "/(%w+)[%w%.]*$") :: string
		Scripts.new(className, name, parent, fs.readFile(`{root}/server/scripts/live/fixture/{path}`))
	end
	local fixture = Scripts.new("Folder", "Fixture", place.ServerScriptService)
	add(fixture, "Script", "server/Main.server.luau")
	add(fixture, "Script", "server/Asks.server.luau")
	add(fixture, "ModuleScript", "server/State.luau")
	add(place.ReplicatedFirst, "LocalScript", "first/Answers.client.luau")
	local remotes = Scripts.new("Folder", "Remotes", place.ReplicatedStorage)
	for _, name in { "Named", "Anonymous", "Ask" } do
		Scripts.new("RemoteFunction", name, remotes)
	end
	return place
end

local function player(number: number, isNumbered: boolean): any
	local made = Scripts.new("Player", `Player{number}`)
	made.UserId = if isNumbered then -number else 1
	Scripts.new("PlayerGui", "PlayerGui", made)
	return made
end

-- What one playtest's DataModels share. The scripts are as they are in the edit place right now.
function World.test(window: any, players: number, isMultiplayer: boolean): any
	local test: any = { place = Scripts.copy(window.place), players = {}, handlers = {}, joined = PluginLinks.signal() }
	for number = 1, players do
		test.players[number] = player(number, isMultiplayer)
	end
	return test
end

-- A finger's touches, as UserInputService tells a game of them. A tap presses the button under it.
local function touchInput(own: any): any
	local events: any = {}
	for _, name in { "TouchStarted", "TouchEnded", "TouchLongPress", "TouchPinch" } do
		events[name] = PluginLinks.signal()
	end
	local down: { [number]: any } = {}
	local spread: number? = nil
	local function apart(): number?
		local points = {}
		for _, touch in down do
			table.insert(points, touch.Position)
		end
		return if #points == 2 then (points[1] - points[2]).Magnitude else nil
	end
	local function press(at: any)
		Scripts.each(own.PlayerGui, function(gui)
			if gui.ClassName ~= "TextButton" or broken("taps press nothing") then return end
			local from, size = gui.Position, gui.Size
			local x, y = at.X - from.X.Offset, at.Y - from.Y.Offset
			if x >= 0 and y >= 0 and x <= size.X.Offset and y <= size.Y.Offset then gui.Activated.fire() end
		end)
	end
	events.CreateVirtualInput = function(): any
		return {
			SendTouch = function(_: any, id: number, state: string, at: any)
				if state == "Begin" then
					down[id] = { Position = at, from = at, since = os.clock() }
					spread = apart()
					events.TouchStarted.fire(down[id])
					return
				end
				local touch = down[id]
				touch.Position = at
				if state == "Change" then
					local now = apart()
					if now and spread then events.TouchPinch.fire(nil, now / spread) end
					return
				end
				down[id] = nil
				events.TouchEnded.fire(touch)
				if (at - touch.from).Magnitude > 1 then return end
				if os.clock() - touch.since >= LONG_PRESS_SECONDS then events.TouchLongPress.fire() else press(at) end
			end,
		}
	end
	return events
end

-- One more player, whom the server sees before that player's own DataModel runs.
function World.join(test: any, number: number)
	test.players[number] = player(number, true)
	test.joined.fire(test.players[number])
end

-- One DataModel's share. `test` is nil in edit, `number` only given in a client.
function World.new(window: any, role: string, test: any?, number: number?, life: any): any
	local place = if test then Scripts.copy(test.place) else window.place
	local own: any = if test and number then test.players[number] else nil
	local attributes: { [string]: any } = {}

	window.debugging = window.debugging or Debugger.Shared()
	-- A held DataModel answers nobody.
	local debugger = Debugger.new(window.debugging, function(isHeld: boolean)
		if life.held then life.held(isHeld) end
	end)
	local world: any = { debugger = debugger, place = place, player = own, game = { G = {} }, plugin = { G = {} } }
	world.services = {
		ScriptDebuggerService = Scripts.Debugger(debugger.service),
		CollectionService = {
			AddTag = function(_: any, instance: any, tag: string)
				instance:AddTag(tag)
			end,
			RemoveTag = function(_: any, instance: any, tag: string) instance:RemoveTag(tag) end,
			GetTagged = function(_: any, tag: string): { any }
				local tagged = {}
				Scripts.each(place, function(instance)
					if instance[`#{tag}`] then table.insert(tagged, instance) end
				end)
				return tagged
			end,
		},
		UserInputService = touchInput(own),
	}
	for _, name in CONTAINERS do
		world.services[name] = place[name]
	end
	world.services.ChangeHistoryService = History.new(if role == "edit" then place else Scripts.new("DataModel", "none"))
	world.workspace = {
		GetChildren = function(): { any } return {} end,
		GetAttribute = function(_: any, name: string): any return attributes[name] end,
		SetAttribute = function(_: any, name: string, value: any) attributes[name] = value end,
	}
	function world.find(): { any }
		local found = {}
		Scripts.each(place, function(instance)
			if instance:IsA("LuaSourceContainer") then table.insert(found, instance) end
		end)
		return found
	end
	function world.new(className: string): any
		local made = Scripts.new(className, className)
		if className == "TextButton" then made.Activated = PluginLinks.signal() end
		return made
	end

	-- What a DataModel's scripts wait on never comes once it's gone.
	local waits = setmetatable({
		wait = function(seconds: number?): number
			local waited = task.wait(seconds)
			if life.dead then coroutine.yield() end
			return waited
		end,
	}, { __index = DataModel.task })

	-- Each VM has its own globals and its own copy of every module.
	function world.environment(vm: any, base: { [string]: any }): { [string]: any }
		vm.required = vm.required or {}
		local environment = table.clone(base)
		environment._G = vm.G
		environment.workspace = world.workspace
		environment.UDim2 = roblox.UDim2
		environment.typeof = function(value: any): string
			return if Scripts.isInstance(value) then "Instance" else typeof(value)
		end
		environment.require = function(target: any): any
			assert(Scripts.isInstance(target) and target.Source, "the sim only requires scripts")
			if vm.required[target] == nil then vm.required[target] = Scripts.run(target, environment) end
			return vm.required[target]
		end
		return environment
	end

	-- Starts the game's own scripts, before any plugin is there.
	function world.start(base: { [string]: any })
		if role ~= "client" or not broken("clients get no logpoints") then Scripts.carryPoints(place) end
		if place.ReplicatedStorage:FindFirstChild("Remotes") then
			for _, remote in rawget(place.ReplicatedStorage.Remotes, "children") do
				Scripts.link(remote, (test :: any).handlers, own or "server")
			end
		end
		local environment = world.environment(world.game, base)
		environment.task = waits
		local class = if role == "server" then "Script" else "LocalScript"
		for _, instance in world.find() do
			if instance.ClassName == class then task.spawn(Scripts.run, instance, environment) end
		end
		if role == "client" and window.isFixture then task.spawn(Scripts.run, Scripts.new("LocalScript", "Main", nil, CLIENT), environment) end
	end
	return world
end

return World
