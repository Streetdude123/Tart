--!strict

-- Stands in for Studio windows on one machine: `lune run tests/sim/Studio <json>`. Each window runs the
-- plugin's real bridge, playtest and timeline code against a real Gizmo server, and a test DataModel
-- that ends dies without a goodbye, which is the hardest case for the server. test-studio-sim.mjs drives it.

local net = require("@lune/net")
local process = require("@lune/process")
local serde = require("@lune/serde")
local stdio = require("@lune/stdio")
local task = require("@lune/task")
local luau = require("@lune/luau")

local DataModel = require("./DataModel")
local PluginLinks = require("./PluginLinks")
local Snippets = require("./Snippets")

type Config = {
	root: string,
	port: string,
	token: string,
	-- False for a Studio from before PluginConnectionService.
	links: boolean,
	windows: { { name: string, placeId: number } },
}

local config: Config = serde.decode("json", process.args[1])
-- When Studio links a test's DataModels after it starts, as measured, but this much sooner.
local HURRY = 0.05
local LINKED_AT = {
	solo = { server = 0.35, clients = 2.4, each = 0 },
	multiplayer = { server = 6.4, clients = 16.1, each = 1 },
}
-- How long after that the plugin in it runs. Not measured, except that it isn't there yet.
local LOADS_AFTER = 0.05
local TOOLS = { "Peer", "Playtest", "RunTimeline", "TimelinePart" }

local requestCount = 0
local socketCount = 0

local function say(event: { [string]: any })
	stdio.write(serde.encode("json", event) .. "\n")
end

type Life = { dead: boolean, edit: boolean, close: any, pid: number }

local function transport(life: Life)
	local function request(options: any): any
		requestCount += 1
		if life.dead then
			coroutine.yield()
		end
		local headers = table.clone(options.Headers)
		headers["X-Sim-Pid"] = tostring(life.pid)
		local response = net.request({
			url = (string.gsub(options.Url, "localhost", "127.0.0.1")),
			method = options.Method,
			headers = headers,
			body = options.Body,
		})
		if life.dead then
			coroutine.yield()
		end
		return { StatusCode = response.statusCode, Body = response.body }
	end

	local function openSocket(options: any): any
		local client = {
			Opened = DataModel.Event(),
			MessageReceived = DataModel.Event(),
			Error = DataModel.Event(),
			Closed = DataModel.Event(),
		}
		local socket: any = nil
		function client.Send(_: any, data: string)
			task.spawn(socket.send, socket, data)
		end
		socketCount += 1
		local id = socketCount
		function client.Close(_: any)
			-- Lune never sends a close while a read is waiting, so the driver drops the connection instead.
			say({ event = "closed", socket = id })
		end
		life.close = client.Close
		task.spawn(function()
			local ok, opened = pcall((net :: any).socket, `{options.Url}/?pid={life.pid}&socket={id}`)
			if not ok then
				if life.edit then
					-- The server under test is gone, and killing a tool shim leaves this process behind.
					process.exit(0)
				end
				client.Closed.Fire()
				return
			end
			socket = opened
			client.Opened.Fire()
			while true do
				local message = socket:next()
				if message == nil then
					break
				end
				if not life.dead then
					client.MessageReceived.Fire(message)
				end
			end
			if not life.dead then
				client.Closed.Fire()
			end
		end)
		return client
	end
	return request, openSocket
end

local compiler = {
	Compile = function(source: string, parameters: string): (any, string?)
		local ok, run = pcall(function()
			return luau.load(`return function({parameters}) {source}\nend`, {
				environment = { task = task, os = os, error = error, tostring = tostring },
			})()
		end)
		return if ok then run else nil, if ok then nil else tostring(run)
	end,
	WatchedRequire = function(): (any, () -> string?)
		return nil, function() return nil end
	end,
}

-- Sim only: answers from any DataModel, as slowly and as much as asked.
local function replyTool(number: number): any
	return {
		Definition = { name = "reply", description = "Sim only.", inputSchema = { type = "object" } },
		Run = function(arguments: any): any
			if arguments.wait then
				task.wait(arguments.wait)
			end
			return if arguments.bytes then string.rep("é", arguments.bytes // 2) else `player {number}`
		end,
	}
end

local function boot(window: any, role: string, pid: number, test: any?, extraTools: { any }, links: any?, number: number?): any
	local life: Life = { dead = false, edit = role == "edit", close = nil, pid = pid }
	local request, openSocket = transport(life)
	local studio = {
		EditModeActive = role == "edit",
		GetTestArgs = function()
			return if role == "client" then error("unreliable on a client") else (test :: any).args
		end,
		EndTest = function()
			(test :: any).endTest()
		end,
	}
	local load: (path: string) -> any
	load = DataModel.new({
		root = config.root,
		name = window.name,
		placeId = window.placeId,
		isServer = role ~= "client",
		isClient = role == "edit",
		request = request,
		openSocket = openSocket,
		services = {
			StudioTestService = if role == "edit" then window.testService else studio,
			ReplicatedStorage = if test then test.storage(role) else {},
			Players = { LocalPlayer = if number then { UserId = -number } else nil },
			PluginConnectionService = links,
		},
		overrides = {
			["Exec/Inject"] = compiler,
			["Env"] = {},
			["Exec/Libs"] = {
				Preload = function() end,
				Answer = function(_: any, run: () -> any): any
					return run()
				end,
			},
			["Log/Buffer"] = { written = 0, Since = function() return {} end },
			["Exec/Host"] = { Explain = function(problem: string): string return problem end },
			-- The game's VM is this one, so a timeline's context needs no second copy.
			["Exec/GameVm"] = {
				Call = function(_: any, operation: string, request: any): ...any
					if operation == "Timeline" then
						return load("Timeline/Part").Run(request)
					end
				end,
			},
		},
		warn = function(...: any)
			say({ event = "warn", window = window.name, role = role, text = tostring((...)) })
		end,
	})

	local snippets: { any } = Snippets.Tools(window, role, life, load)
	local Registry = load("Bridge/Registry")
	Registry.Collect = function()
		table.clear(Registry.definitions)
		for _, name in TOOLS do
			local tool = load(`Tools/{name}`)
			Registry.byName[tool.Definition.name] = tool
			table.insert(Registry.definitions, tool.Definition)
		end
		for _, extra in { extraTools, snippets } do
			for _, tool in extra do
				Registry.byName[tool.Definition.name] = tool
				table.insert(Registry.definitions, tool.Definition)
			end
		end
	end
	local Bridge = load("Bridge")
	Bridge.Init({}, { GetPlaceGuid = function() return "machine-guid" end })
	return { life = life, load = load, Bridge = Bridge }
end

local function runTest(window: any, players: number, args: any, ownProcesses: boolean): ()
	local attributes: { [string]: any } = {}
	local changed = DataModel.Event()
	local members: { any } = {}
	window.members, window.clients = members, 0
	local done = false
	local thread = coroutine.running()
	local joined = 0
	local test = {
		args = args,
		storage = function(role: string): any
			return {
				SetAttribute = function(_: any, name: string, value: any)
					assert(role ~= "client", "a client's attribute wouldn't replicate")
					attributes[name] = value
					changed.Fire()
				end,
				GetAttribute = function(_: any, name: string): any
					return attributes[name]
				end,
				GetAttributeChangedSignal = function(): any
					return changed
				end,
			}
		end,
	} :: any
	function test.finish()
		if done then
			return
		end
		done = true
		for _, member in members do
			member.life.dead = true
			if ownProcesses then
				say({ event = "died", pid = member.life.pid })
			end
			if member.life.close then
				member.life.close()
			end
		end
		-- The links outlast the test, one longer than the other.
		for index, link in window.linked do
			link.toEdit.frozen, link.toEdit.mute = true, true
			local late = if #window.linked > 1 then (index - 1) / (#window.linked - 1) else 1
			local span = PluginLinks.LOST_AFTER
			task.delay(span.first + (span.last - span.first) * late, link.lose)
		end
		window.linked = {}
		task.spawn(thread)
	end
	function test.endTest()
		task.defer(test.finish)
	end
	window.finish, window.endTest = test.finish, test.endTest

	if window.links then
		local kind = if ownProcesses then "multiplayer" else "solo"
		local at = LINKED_AT[kind]
		local function spawnAt(delay: number, role: string, number: number?)
			task.delay(delay * HURRY, function()
				if done then
					return
				end
				local service, link = PluginLinks.Spawn(window.links)
				link.number = number
				table.insert(window.linked, link)
				task.wait(LOADS_AFTER)
				if done then
					return
				end
				local member = boot(window, role, window.pid, test, { replyTool(number or 0) }, service, if ownProcesses then number else nil)
				table.insert(members, member)
				member.load("Playtest/Attach").Start(config.port, nil)
			end)
		end
		spawnAt(at.server, "server")
		for index = 1, players do
			-- Last player first, so the order they are linked in isn't their number.
			spawnAt(at.clients + at.each * (index - 1), "client", players - index + 1)
		end
		coroutine.yield()
		return
	end

	local function join(role: string)
		-- A multiplayer test's DataModels are processes the window launched; a solo test's share its own.
		local member = boot(window, role, window.pid + (if ownProcesses then #members + 1 else 0), test, { replyTool(joined) })
		joined += 1
		table.insert(members, member)
		member.load("Playtest/Attach").Start(config.port, config.token)
	end
	join("server")
	for _ = 1, players do
		task.delay(0.1, function()
			if not done then
				join("client")
			end
		end)
	end
	coroutine.yield()
end

for index, spec in config.windows do
	local window: any = { name = spec.name, placeId = spec.placeId, pid = index * 1000 }
	if config.links then
		window.links = PluginLinks.Edit()
	end
	window.linked = {}
	local editModeChanged = DataModel.Event()
	window.testService = {
		EditModeActive = true,
		GetPropertyChangedSignal = function(): any
			return editModeChanged
		end,
		ExecutePlayModeAsync = function(self: any, args: any)
			self.EditModeActive = false
			runTest(window, 1, args, false)
			task.wait(0.05)
			self.EditModeActive = true
			editModeChanged.Fire()
		end,
		-- Edit mode stays active through a multiplayer test, as it does in Studio.
		ExecuteMultiplayerTestAsync = function(_: any, players: number, args: any)
			if window.refuses then
				error("a test is already running")
			end
			runTest(window, players, args, true)
		end,
	}

	-- What a person at this window can do.
	local hands = {
		Definition = { name = "hands", description = "Sim only.", inputSchema = { type = "object" } },
		Run = function(arguments: any): any
			if arguments.press == "play" then
				task.spawn(window.testService.ExecutePlayModeAsync, window.testService, nil)
			elseif arguments.press == "multiplayer" then
				task.spawn(window.testService.ExecuteMultiplayerTestAsync, window.testService, arguments.players, nil)
			elseif arguments.press == "stop" then
				window.finish()
			elseif arguments.press == "refuse" then
				window.refuses = true
			elseif arguments.press == "freeze" or arguments.press == "leave" then
				for index, link in window.linked do
					if link.number == arguments.player then
						link.toEdit.frozen = true
						if arguments.press == "leave" then
							table.remove(window.linked, index)
							link.lose()
						end
						break
					end
				end
			end
			if arguments.press == "count links" then
				return tostring(#window.links:GetPluginConnectionsOfType("Test"))
			end
			return tostring(requestCount)
		end,
	}
	local edit = boot(window, "edit", window.pid, nil, { hands, replyTool(0) }, window.links)
	edit.load("Playtest/Session").Watch()
	edit.Bridge.Connect(config.port, config.token)
end

task.wait(120)
