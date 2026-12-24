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

local config: any = serde.decode("json", process.args[1])

local definitions: { [string]: any } = {}
for _, definition in serde.decode("json", fs.readFile(`{config.root}/server/plugin-tools.json`)) do
	definitions[definition.name] = definition
end

local Snippets = {}

local function node(path: string): any
	return setmetatable({ __path = path }, {
		__index = function(self: any, key: string): any
			if key == "WaitForChild" then
				return function(_: any, name: string): any
					return node(`{path}.{name}`)
				end
			end
			return nil
		end,
	})
end

local enums = setmetatable({}, {
	__index = function(): any
		return setmetatable({}, { __index = function(_: any, key: string): string return key end })
	end,
})

-- `load` requires the plugin's modules: its own Runner and Scope run the snippets, so a cancel is the real one.
function Snippets.Tools(window: any, role: string, life: any, load: (path: string) -> any): { any }
	local Deadline, Runner, Scope = load("Exec/Deadline"), load("Exec/Runner"), load("Exec/Scope")
	local logs: { { severity: string, text: string } } = {}
	local messageOut: { (...any) -> () } = {}
	local number: number? = nil
	if role == "client" then
		window.clients += 1
		number = window.clients
	end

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

	if role == "server" then
		local state = { token = `sim-{math.random(1, 1e9)}`, ticks = 0 }
		window.state = state
		log("print", `[fixture] token {state.token}`)
		log("print", "[fixture] noisy printed")
		log("error", "ServerScriptService.Fixture.Noisy:11: [fixture] noisy failed")
		task.spawn(function()
			while not life.dead do
				task.wait(0.1)
				state.ticks += 1
			end
		end)
	end

	local function players(): { any }
		local list = {}
		for index = 1, #(window.members or {}) - 1 do
			table.insert(list, { Name = `Player{index}` })
		end
		return list
	end

	local paused, isStoryMounted = false, false
	local marks: { [string]: any } = { LiveGameAt = os.clock() - 0.6, LivePluginAt = os.clock(), LiveSawPlugin = false }
	local services: { [string]: any } = {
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
		Players = { LocalPlayer = if number then { Name = `Player{number}` } else nil, GetPlayers = players },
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
		StudioCaptureService = { CanCaptureScreenshot = function() return false end },
		HttpService = DataModel.HttpService({
			isServer = role ~= "client",
			streams = life.streams,
			openSocket = function(): any
				return { Closed = DataModel.Event(), Close = function() end }
			end,
			request = function(options: any): any
				return net.request({ url = options.Url, method = options.Method, body = options.Body })
			end,
		} :: any),
		StudioTestService = setmetatable({ EndTest = function() window.endTest() end }, { __index = window.testService }),
		StarterGui = { FindFirstChild = function(): any return if isStoryMounted then {} else nil end },
		ServerScriptService = node("ServerScriptService"),
		ReplicatedStorage = node("ReplicatedStorage"),
	}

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

	local game = {
		Name = window.name,
		GetService = function(_: any, name: string): any
			return services[name] or error(`the sim has no {name}`)
		end,
	}

	local kept: { [string]: any } = { live = { Dispatch = load("Bridge/Dispatch") } }
	local run: (arguments: any) -> any
	function run(arguments: any): any
		local cursor = #logs
		local gizmo: any = {
			state = kept,
			OnEnd = Scope.OnEnd,
			Make = function(className: string, properties: any): any
				assert(className == "ModuleScript", `the sim can't make a {className}`)
				return { source = properties.Source }
			end,
			Remotes = {
				WatchAll = function() return 2, "not watched, since RemoteFunction callbacks can't be read: Named, Anonymous" end,
				Calls = function() return {} end,
			},
			Tool = function(_: string, inner: any): (boolean, string, any)
				local reply = run(inner)
				return not reply.isError, if reply.isError then reply.content[1].text else "", reply.structuredContent
			end,
		}
		local environment = {
			game = game,
			gizmo = gizmo,
			task = tasks,
			workspace = { GetChildren = function(): { any } return {} end },
			Enum = enums,
			version = function(): string return "simulated" end,
			Instance = {
				new = function(className: string): any
					if className == "BindableFunction" then
						return { Invoke = function(self: any, ...: any): ...any return self.OnInvoke(...) end }
					end
					assert(className == "BindableEvent", `the sim has no {className}`)
					local event = DataModel.Event()
					return { Event = event, Fire = function(_: any, ...: any) event.Fire(...) end }
				end,
			},
			typeof = typeof,
			print = function(...: any) log("print", tostring((...))) end,
			warn = function(...: any) log("warn", tostring((...))) end,
			require = function(target: any): any
				if target.source then
					return luau.load(target.source, { environment = { print = function(...: any) log("print", tostring((...))) end } })()
				end
				assert(target.__path == "ServerScriptService.Fixture.State", "the sim only has the fixture's State module")
				-- The plugin's VM has its own require cache, so there the game's module is a fresh copy.
				return if arguments.vm ~= "plugin" then window.state else { token = "never started", ticks = 0 }
			end,
		}
		local ok, value = pcall(luau.load :: any, arguments.code, { debugName = "snippet", environment = environment })
		if ok then
			ok, value = Runner.Run(value, { deadline = Deadline.Within(Scope.Deadline(), arguments.timeoutSeconds or 10) })
		end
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

	return { { Definition = definitions.mount_story, Run = mountStory }, { Definition = definitions.run_luau, Run = run }, { Definition = definitions.get_logs, Run = readLogs } }
end

return Snippets
