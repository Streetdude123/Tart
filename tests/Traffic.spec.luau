--!strict

local expectContains = require("./expectContains")
local loadPlugin = require("./loadPlugin")

local task = require("@lune/task")

local Spec = {}

local Blame = loadPlugin("Lib/Blame")
local Verdict = loadPlugin("Lib/Verdict")
local Scope = loadPlugin("Exec/Scope")

local function fakeGame(isServer: boolean): any
	local world: any = { listening = 0 }

	local function signal(waiting: { any }?): any
		local handlers: { [any]: (...any) -> () } = {}
		return {
			Connect = function(_: any, handler: (...any) -> ()): any
				local connection: any = {}
				handlers[connection] = handler
				world.listening += 1
				for _, arguments in waiting or {} do
					task.defer(handler, table.unpack(arguments))
				end
				function connection.Disconnect()
					if handlers[connection] then world.listening -= 1 end
					handlers[connection] = nil
				end
				return connection
			end,
			Fire = function(...: any)
				for _, handler in handlers do
					handler(...)
				end
			end,
			Wait = function() task.wait() end,
		}
	end

	local function instance(name: string, parent: any, attributes: { [string]: any }?): any
		local made: any = { Name = name, ClassName = "Part", Parent = parent, children = {}, DescendantAdded = signal(), AttributeChanged = signal() }
		if parent then table.insert(parent.children, made) end
		function made.IsA(_: any, class: string): boolean return class == "BasePart" end
		function made.IsDescendantOf(self: any, ancestor: any): boolean
			local above = self.Parent
			while above and above ~= ancestor do
				above = above.Parent
			end
			return above ~= nil
		end
		function made.GetFullName(self: any): string
			return if parent and parent ~= world.game then `{parent:GetFullName()}.{name}` else name
		end
		function made.GetAttributes(): any return attributes or {} end
		function made.GetDescendants(self: any): { any }
			local all: { any } = {}
			for _, inside in self.children do
				table.insert(all, inside)
				table.move(inside:GetDescendants(), 1, #inside:GetDescendants(), #all + 1, all)
			end
			return all
		end
		return made
	end

	local game = instance("Game", nil)
	world.game, world.instance = game, instance
	local services: { [string]: any } = { RunService = { IsServer = function(): boolean return isServer end, Heartbeat = signal() } }
	for _, name in { "Workspace", "ReplicatedStorage", "Players", "ServerStorage", "ServerScriptService" } do
		services[name] = instance(name, game)
		services[name].ClassName = name
	end
	services.Workspace.DistributedGameTime = 1
	world.services = services
	local remotes: { any } = {}
	function world.remote(name: string, waiting: { any }?): any
		local remote = instance(name, services.ReplicatedStorage)
		remote[if isServer then "OnServerEvent" else "OnClientEvent"] = signal(waiting)
		table.insert(remotes, remote)
		return remote
	end
	game.ItemChanged = signal()
	function game.GetService(_: any, name: string): any return services[name] end
	function game.QueryDescendants(): { any } return remotes end

	world.Traffic = loadPlugin("Lib/Traffic", {
		modules = { Blame = Blame, Verdict = Verdict },
		globals = { game = game, workspace = services.Workspace },
	})
	return world
end

local Size = fakeGame(true).Traffic.Size

Spec["a value's size counts what is inside it, and a list's keys are free"] = function()
	assert(Size("12345") == 7 and Size(buffer.create(100)) == 102)
	assert(Size({ 1, 2 }) == 20, tostring(Size({ 1, 2 })))
	assert(Size({ hp = 1 }) == 2 + 4 + 9)
	assert(Size({ { name = "abc" } }) == 2 + 2 + 6 + 5)
end

Spec["a table that holds itself has a size"] = function()
	local loop: any = {}
	loop.again = loop
	local size = Size(loop)
	assert(size > 2 and size < 1000, tostring(size))
end

Spec["events that waited for a listener are noted, not counted as traffic"] = function()
	local world = fakeGame(false)
	local late = world.remote("Late", { { "a" }, { "b" }, { "c" } })
	local busy = world.remote("Busy")
	local hear = world.Traffic.Watch()
	task.wait(1)
	for _ = 1, 100 do
		busy.OnClientEvent.Fire("abc")
	end
	local got = hear()
	assert(#got.heard == 1 and got.heard[1].name == "ReplicatedStorage.Busy", tostring(#got.heard))
	assert(got.heard[1].amount == "fired 100 times/s with about 14 bytes", got.heard[1].amount)
	assert(math.abs(got.heard[1].weight - 1400 / 1024) < 0.01, tostring(got.heard[1].weight))
	expectContains(got.note, `waited for a listener on {late:GetFullName()}`)
end

Spec["the server's changes are named by what they cost to send, without those no player gets, apart from what it hears"] = function()
	local world = fakeGame(true)
	local door = world.instance("Door", world.services.Workspace)
	local lamp = world.instance("Lamp", world.services.Workspace, { Lit = true })
	local spare = world.instance("Spare", world.services.ServerStorage)
	local remote, player = world.remote("Aim"), { Name = "Player1" }
	local hear = world.Traffic.Watch()
	task.wait(1)
	for _ = 1, 60 do
		world.game.ItemChanged.Fire(door, "CFrame")
		world.game.ItemChanged.Fire(door, "Position")
		lamp.AttributeChanged.Fire("Lit")
		remote.OnServerEvent.Fire(player)
	end
	for _ = 1, 900 do
		world.game.ItemChanged.Fire(spare, "CFrame")
	end
	local got = hear()
	local said: { string } = {}
	for _, change in got.changes do
		table.insert(said, `{change.name} {change.amount}`)
	end
	local text = table.concat(said, "; ")
	assert(text == "Workspace.Door moved 60 times/s; Workspace.Lamp attribute Lit changed 60 times/s", text)
	assert(#got.heard == 1 and got.heard[1].amount == "fired 60 times/s with about 9 bytes", got.heard[1].amount)
end

Spec["of two players who send, the heavier one is told, not both together"] = function()
	local world = fakeGame(true)
	local aim, chat = world.remote("Aim"), world.remote("Chat")
	local light, heavy = { Name = "Light" }, { Name = "Heavy" }
	local hear = world.Traffic.Watch()
	task.wait(1)
	for index = 1, 60 do
		world.services.Workspace.DistributedGameTime = 1 + index // 2
		aim.OnServerEvent.Fire(light, "abc")
		aim.OnServerEvent.Fire(heavy, "abc")
		if index <= 20 then chat.OnServerEvent.Fire(heavy, "abc") end
	end
	local heard = hear().heard
	table.sort(heard, function(a: any, b: any) return a.weight > b.weight end)
	assert(#heard == 2 and heard[1].name == "ReplicatedStorage.Aim" and heard[2].name == "ReplicatedStorage.Chat", tostring(#heard))
	assert(heard[1].amount == "fired 60 times/s with about 14 bytes", heard[1].amount)
	assert(math.abs(heard[1].pace - 31) < 0.1, `in {heard[1].pace} frames a second`)
end

Spec["one event is enough to know a remote's size"] = function()
	local world = fakeGame(false)
	local remote = world.remote("Save")
	local hear = world.Traffic.Watch()
	task.wait(1)
	remote.OnClientEvent.Fire("abc")
	local save = hear().heard[1]
	assert(save and save.amount == "fired 1 times/s with about 14 bytes", save and save.amount)
end

Spec["what was moved and is gone by the end is named where it was"] = function()
	local world = fakeGame(true)
	local shots = world.instance("Shots", world.services.Workspace)
	local hear = world.Traffic.Watch()
	task.wait(1)
	for _ = 1, 20 do
		local shot = world.instance("Bullet", shots)
		world.game.ItemChanged.Fire(shot, "CFrame")
		shot.Parent = nil
	end
	local changes = hear().changes
	assert(changes[1].name == "Workspace.Shots.Bullet x20", changes[1].name)
end

Spec["what the server moves again and again is jerky, and a door that opens isn't"] = function()
	local world = fakeGame(true)
	local lift = world.instance("Lift", world.services.Workspace)
	local door = world.instance("Door", world.services.Workspace)
	local hear = world.Traffic.Watch()
	task.wait(1)
	for index = 1, 5 do
		world.game.ItemChanged.Fire(lift, "CFrame")
		if index <= 2 then world.game.ItemChanged.Fire(door, "CFrame") end
	end
	local jerky = hear().jerky
	assert(#jerky == 1 and jerky[1].name == "Workspace.Lift", jerky[1] and jerky[1].name)
end

Spec["no listener is left, whether it ends or is stopped"] = function()
	for _, isStopped in { false, true } do
		local world = fakeGame(true)
		world.remote("Aim")
		world.instance("Lamp", world.services.Workspace, { Lit = true })
		local scope = Scope.Root(Scope.Deadline(), 0)
		Scope.Spawn(scope, function()
			local hear = world.Traffic.Watch()
			task.wait(1)
			hear()
		end)
		task.wait(0.5)
		assert(world.listening == 6, `{world.listening} listeners`)
		if isStopped then
			Scope.Stop(scope)
			Scope.Clean(scope)
		else
			task.wait(1)
		end
		assert(world.listening == 0, `{world.listening} left, stopped: {isStopped}`)
	end
end

return Spec
