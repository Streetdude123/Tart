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
local Snippets = require("./Snippets")

type Config = { root: string, port: string, token: string, windows: { { name: string, placeId: number } } }

local config: Config = serde.decode("json", process.args[1])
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

local function boot(window: any, role: string, pid: number, test: any?, extraTools: { any }?): any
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
		},
		overrides = {
			["Exec/Inject"] = compiler,
			["Env"] = {},
			["Exec/Libs"] = { Sync = function() end, Preload = function() end },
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

	local snippets: { any } = Snippets.Tools(window, role, life)
	local Registry = load("Bridge/Registry")
	Registry.Collect = function()
		table.clear(Registry.definitions)
		for _, name in TOOLS do
			local tool = load(`Tools/{name}`)
			Registry.byName[tool.Definition.name] = tool
			table.insert(Registry.definitions, tool.Definition)
		end
		for _, extra in { extraTools or {}, snippets } :: { { any } } do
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
	window.members, window.clients, window.endedAt = members, 0, nil
	local done = false
	local thread = coroutine.running()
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
		window.endedAt = os.clock()
		for _, member in members do
			member.life.dead = true
			if ownProcesses then
				say({ event = "died", pid = member.life.pid })
			end
			if member.life.close then
				member.life.close()
			end
		end
		task.spawn(thread)
	end
	-- Links to a test go 0.4 to 0.9 s after EndTest, measured on Studio 0.751.
	function test.endTest()
		task.delay(0.4, test.finish)
	end
	window.finish, window.endTest = test.finish, test.endTest

	local function join(role: string)
		-- A multiplayer test's DataModels are processes the window launched; a solo test's share its own.
		local member = boot(window, role, window.pid + (if ownProcesses then #members + 1 else 0), test)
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
			end
			return tostring(requestCount)
		end,
	}
	local edit = boot(window, "edit", window.pid, nil, { hands })
	edit.load("Playtest/Session").Watch()
	edit.Bridge.Connect(config.port, config.token)
end

task.wait(120)
