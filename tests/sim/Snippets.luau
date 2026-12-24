--!strict

-- run_luau and get_logs for the simulated Studio, playing the fixture in server/scripts/live: enough engine for that
-- runner's own checks, and no more. What it copies: MessageOut fires, and the history grows, a frame after the print; it hands on a structured
-- log's context (LogService docs).

local fs = require("@lune/fs")
local luau = require("@lune/luau")
local process = require("@lune/process")
local serde = require("@lune/serde")
local net = require("@lune/net")
local task = require("@lune/task")

local DataModel = require("./DataModel")
local broken = require("./broken")

local config: any = serde.decode("json", process.args[1])

local definitions: { [string]: any } = {}
for _, definition in serde.decode("json", fs.readFile(`{config.root}/server/plugin-tools.json`)) do
	definitions[definition.name] = definition
end

local Snippets = {}

local enums = setmetatable({}, {
	__index = function(): any
		return setmetatable({}, { __index = function(_: any, key: string): string return key end })
	end,
})

-- `load` requires the plugin's modules: its own Runner and Scope run the snippets, so a cancel is the real one.
-- Fills `forSnippets` with what a snippet sees, for the timeline's events too.
function Snippets.Tools(window: any, role: string, life: any, load: (path: string) -> any, world: any, forSnippets: { [string]: any }, kept: { [string]: any }): { any }
	local Deadline, Runner, Scope = load("Exec/Deadline"), load("Exec/Runner"), load("Exec/Scope")
	local Steps = load("Exec/Steps")
	if role == "edit" then Runner.Record = Steps.Begin end
	local logs: { { severity: string, text: string } } = {}
	local messageOut: { (...any) -> () } = {}

	local unheard: number, listening: { thread } = 0, {}
	local function log(severity: string, text: string, context: any?)
		unheard += 1
		-- Studio says it after the frame's Heartbeat, so not even deferred work hears it first.
		task.delay(0, function()
			table.insert(logs, { severity = severity, text = text })
			for _, fn in table.clone(messageOut) do
				fn(text, severity, context)
			end
			unheard -= 1
			if unheard == 0 then
				local woken = listening
				listening = {}
				for _, thread in woken do
					task.spawn(thread)
				end
			end
		end)
	end

	if role == "edit" then
		world.services.ChangeHistoryService.warned = function(text: string)
			if not Steps.IsUndoNoise(text) then log("warn", text) end
		end
	end

	if role == "server" then
		log("print", "[fixture] noisy printed")
		log("error", "ServerScriptService.Fixture.Noisy:11: [fixture] noisy failed")
	end

	local function players(): { any }
		return if window.test then window.test.players else {}
	end

	local paused, isStoryMounted = false, false
	local marks: { [string]: any } = { LiveGameAt = os.clock() - 0.6, LivePluginAt = os.clock(), LiveSawPlugin = false }
	local services: { [string]: any } = table.clone(world.services)
	for name, service in {
		PluginConnectionService = {
			GetPluginConnectionsOfType = function(_: any, kind: string): { any }
				return if role == "edit" and window.links then window.links:GetPluginConnectionsOfType(kind) else {}
			end,
		},
		RunService = {
			IsServer = function() return role ~= "client" end,
			IsClient = function() return role ~= "server" end,
			GetAttribute = function(_: any, name: string): any return marks[name] end,
			SetAttribute = function(_: any, name: string, value: any) marks[name] = value end,
			IsRunning = function() return not paused end,
			Pause = function() paused = true end,
			Run = function() paused = false end,
		},
		Players = setmetatable({ GetPlayers = players }, { __index = function(_: any, key: string): any
			local own = world.player
			if key ~= "LocalPlayer" or not own or window.life.opens < 2 or not broken("clients trade places") then return own end
			return window.test.players[3 - table.find(window.test.players, own) :: number]
		end }),
		LogService = {
			MessageOut = {
				Connect = function(_: any, fn: (...any) -> ()): any
					table.insert(messageOut, fn)
					return { Disconnect = function() table.remove(messageOut, table.find(messageOut, fn) :: number) end }
				end,
			},
			GetLogHistory = function(): { any }
				local history = {}
				for _, line in logs do
					table.insert(history, { message = line.text })
				end
				return history
			end,
			Output = function(_: any, text: string, context: any)
				log("print", (string.gsub(text, "{(%w+)}", context)), context)
			end,
		},
		HttpService = DataModel.HttpService({
			isServer = role ~= "client",
			streams = life.streams,
			openSocket = function(options: any): any
				local client = { Opened = DataModel.Event(), MessageReceived = DataModel.Event(), Error = DataModel.Event(), Closed = DataModel.Event() }
				local socket: any = nil
				function client.Close()
					if socket then pcall(socket.close, socket) end
				end
				task.spawn(function()
					local ok, opened = pcall((net :: any).socket, options.Url)
					if ok then
						socket = opened
						return
					end
					client.Error.Fire(0, if broken("errors name the URL") then `can't connect to {options.Url}` else "ConnectFail")
					client.Closed.Fire()
				end)
				return client
			end,
			request = function(options: any): any
				return net.request({ url = options.Url, method = options.Method, body = options.Body })
			end,
		} :: any),
		StudioTestService = setmetatable({ EndTest = function() window.endTest() end }, { __index = window.testService }),
		StarterGui = { FindFirstChild = function(): any return if isStoryMounted then {} else nil end },
	} :: { [string]: any } do
		services[name] = service
	end

	-- An error in a spawned thread is logged, and doesn't reach whoever spawned it.
	local tasks = setmetatable({}, { __index = Scope.Task }) :: any
	tasks.spawn = function(fn: any, ...: any): any
		return Scope.Task.spawn(function(...: any)
			local ok, problem = pcall(fn, ...)
			if not ok then
				log("error", tostring(problem))
			end
		end, ...)
	end

	local game: any = setmetatable({
		Name = window.name,
		GetService = function(_: any, name: string): any
			return services[name] or error(`the sim has no {name}`)
		end,
	}, { __index = services })
	for name, signal in world.services.ChangeHistoryService.signals do
		game[name] = signal
	end

	-- Lib/Remotes needs more of an engine than this; what it says of a RemoteFunction's calls comes from Lib/Invokes.
	local invokes: { any } = {}
	local function heardCalls(): { any }
		load("Lib/Invokes").Connect(function(call: any)
			if not table.find(invokes, call) then table.insert(invokes, call) end
		end)
		local render = load("Exec/Serialize").Render
		local rows: { any } = { { remote = "ReplicatedStorage.Remotes.Plain", args = "tick", direction = "client to server" } }
		for _, call in invokes do
			table.insert(rows, {
				remote = if type(call.remote) == "string" then call.remote else call.remote:GetFullName(),
				direction = if call.name == "OnServerInvoke" then "client to server" else "server to client",
				args = render(call.args),
				results = if call.results then render(call.results) else nil,
				why = call.why,
			})
		end
		return rows
	end

	kept.live = { Dispatch = load("Bridge/Dispatch") }
	local base: { [string]: any }
	local run: (arguments: any) -> any
	function run(arguments: any): any
		local cursor = #logs
		local tart: any = {
			state = kept,
			OnEnd = Scope.OnEnd,
			Undo = Steps.Undo,
			Make = function(className: string, properties: any, parent: any?): any
				local made = world.new(className)
				for name, value in properties do
					made[name] = value
				end
				made.Parent = parent
				return made
			end,
			Find = world.find,
			Remotes = {
				WatchAll = function() return 1, nil end,
				Calls = heardCalls,
				Playtest = load("Playtest/InvokeWatch").Playtest,
			},
			Tool = function(name: string, inner: any): (boolean, string, any)
				local reached, reply = load("Bridge").Invoke(name, inner, 120)
				if not reached then return false, reply, nil end
				local json = reply.structuredContent
				if json and json.ok and inner.format ~= "json" then return true, tostring(json.value), json end
				return not reply.isError, if reply.content and reply.content[1] then reply.content[1].text else "", reply.structuredContent
			end,
		}
		-- As in RunLuau: code runs in the game's VM unless it says otherwise, and edit has none.
		local isGame = role ~= "edit" and arguments.vm ~= "plugin"
		local environment = world.environment(if isGame then world.game else world.plugin, base)
		environment.tart = tart
		environment.task = tasks
		local note: string? = nil
		local ok, value = pcall(luau.load :: any, arguments.code, { debugName = "snippet", environment = environment })
		if ok then
			ok, value, note = Runner.Run(value, { deadline = Deadline.Within(Scope.Deadline(), arguments.timeoutSeconds or 10), code = arguments.code })
		end
		if note then value = `{value}\n{note}` end
		if not arguments._quiet then
			task.wait()
			if unheard > 0 then
				table.insert(listening, coroutine.running())
				coroutine.yield()
			end
		end
		if not ok then
			return { content = { { type = "text", text = `error: {value}` } }, isError = true }
		end
		local lines = {}
		for index = cursor + 1, #logs do
			table.insert(lines, `  [{logs[index].severity}] {logs[index].text}`)
		end
		return { structuredContent = { ok = true, value = value, logs = lines } }
	end

	local function readLogs(arguments: any): any
		local lines = {}
		for _, entry in logs do
			if string.find(entry.text, arguments.match or "") then
				table.insert(lines, entry.text)
			end
		end
		return { content = { { type = "text", text = if #lines > 0 then table.concat(lines, "\n") else "no log lines matched" } } }
	end

	local function mountStory(): any
		isStoryMounted = true
		local ok, problem = Runner.Run(function() task.wait(60) end, { deadline = Scope.Deadline(), what = "the story" })
		isStoryMounted = false
		return { content = { { type = "text", text = `story errored while mounting: {problem}` } }, isError = not ok }
	end

	base = {
		game = game,
		Enum = enums,
		version = function(): string return "simulated" end,
		Instance = {
			new = function(className: string): any
				if className == "BindableFunction" then
					return { Invoke = function(self: any, ...: any): ...any return self.OnInvoke(...) end }
				elseif className == "BindableEvent" then
					local event = DataModel.Event()
					return { Event = event, Fire = function(_: any, ...: any) event.Fire(...) end }
				end
				return world.new(className)
			end,
		},
		print = function(...: any) log("print", tostring((...))) end,
		warn = function(...: any) log("warn", tostring((...))) end,
	}
	for name, value in world.environment(world.game, base) do
		forSnippets[name] = value
	end
	if role ~= "edit" then world.start(base) end

	return { { Definition = definitions.mount_story, Run = mountStory }, { Definition = definitions.run_luau, Run = run }, { Definition = definitions.get_logs, Run = readLogs } }
end

return Snippets
