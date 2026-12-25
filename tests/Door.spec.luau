--!strict

-- src/rojo/Door.luau against an App that starts and asks as Rojo's does. That Rojo's own still has this shape, only Studio shows: `syncs-a-project`.

local fs = require("@lune/fs")
local luau = require("@lune/luau")
local task = require("@lune/task")

local Spec: { [string]: () -> () } = {}

local SOURCE = fs.readFile("src/rojo/Door.luau")
local CONNECTS_AFTER = 0.2

type Patch = { removed: { any }, updated: { any }, added: { [string]: any } }

local function thing(path: string, className: string): any
	return { path = path, ClassName = className, GetFullName = function() return path end }
end

local function open(patch: Patch, options: { before: string?, lockedBy: string?, isUnknown: boolean?, fails: string? }?): any
	local with = options or {}
	local studio = { sessions = 0, synced = 0, asked = 0, applied = 0 }
	local modules: { [any]: any } = {}
	local answers: { (answer: string) -> () } = {}

	local ServeSession = {} :: any
	ServeSession.__index = ServeSession
	function ServeSession.onStatusChanged(self, callback)
		self.tell = callback
	end
	function ServeSession.setConfirmCallback(self, callback)
		self.__userConfirmCallback = callback
	end
	function ServeSession.start(self)
		self.tell("Connecting")
		task.delay(CONNECTS_AFTER, function()
			if with.fails then return self.tell("Disconnected", with.fails) end
			local instances = { [studio.game] = "root" }
			local map = { fromIds = { root = studio.game, mod = thing("ServerStorage.Mod", "ModuleScript") }, fromInstances = instances }
			if self.__userConfirmCallback(map, patch, { projectName = "game" }) ~= "Accept" then return self.tell("Disconnected", "Aborted Rojo sync operation") end
			studio.applied += 1
			self.tell("Connected", "game")
		end)
	end

	local Component = {} :: any
	function Component.extend(_self, _name)
		local class = {} :: any
		class.__index = class
		return class
	end

	local function makeApp()
		local App = Component:extend("App")
		if with.isUnknown then return App end
		function App.init(self)
			self.knownProjects = {}
			self.confirmationBindable = { Fire = function(_, answer) table.remove(answers)(answer) end }
		end
		function App.setHost(host) studio.host = host end
		function App.setPort(port) studio.port = port end
		function App.getPriorSyncInfo() return { projectName = with.before } end
		function App.isSyncLockAvailable() return with.lockedBy == nil, with.lockedBy end
		function App.startSession(self)
			studio.sessions += 1
			local session = setmetatable({ __apiContext = { __baseUrl = `http://{studio.host}:{studio.port}` } }, ServeSession) :: any
			session:onStatusChanged(function(status, project)
				if status == "Connected" then self.knownProjects[project] = true end
				if status == "Disconnected" then self.serveSession = nil end
			end)
			session:setConfirmCallback(function(_, _, server)
				if self.knownProjects[server.projectName] then return "Accept" end
				studio.asked += 1
				local thread = coroutine.running()
				table.insert(answers, function(answer) task.spawn(thread, answer) end)
				return coroutine.yield()
			end)
			session:start()
			self.serveSession = session
		end
		return App
	end

	local rojo = { Packages = { Roact = "Roact" } }
	local start = { Parent = rojo, App = "App", ServeSession = "ServeSession" }
	modules.Roact, modules.ServeSession = { Component = Component }, ServeSession
	local function load(module: any): any
		if module == "App" and not modules.App then modules.App = makeApp() end
		return assert(modules[module], tostring(module))
	end
	studio.game = { path = "game", ClassName = "DataModel", GetFullName = function() return "game" end, GetService = function() return { IsEdit = function() return true end } end }
	local door = { Destroy = function() end } :: any
	luau.load(SOURCE, {
		debugName = "Door",
		environment = {
			game = studio.game, script = start, require = load, task = task,
			plugin = { Unloading = { Connect = function() end } },
			Instance = { new = function() return door end },
			typeof = function(value: any) return if type(value) == "table" and value.path then "Instance" else typeof(value) end,
		} :: any,
	})()
	-- Rojo's own start, which comes after it in the file.
	local App = load("App")
	if App.init then
		studio.app = setmetatable({}, App)
		studio.app:init()
	end
	studio.look = function() return door.OnInvoke() end
	studio.connect = function(to: { [string]: any }?)
		local all = { host = "localhost", port = "34872", withinSeconds = 5 } :: any
		for name, value in (to or {}) :: any do all[name] = value end
		return door.OnInvoke(all)
	end
	studio.answer = function(answer: string) table.remove(answers)(answer) end
	return studio
end

local EDIT: any = { id = "mod", changedProperties = { Source = {} } }
local function edits(): Patch return { removed = {}, updated = { EDIT }, added = { a = {} } } end
local function deletes(): Patch return { removed = { thing("ServerStorage.Mine", "Folder") }, updated = {}, added = {} } end

Spec["a place that synced with the project before is connected without a question, and says what came in"] = function()
	local studio = open(edits())
	local now = studio.connect({ isKnown = true })
	assert(now.status == "Connected" and now.project == "game" and now.address == "http://localhost:34872", now.status)
	assert(now.changes.edited == 1 and now.changes.edits[1] == "ServerStorage.Mod: Source" and now.changes.added == 1 and now.changes.deleted == 0)
	assert(studio.asked == 0 and studio.applied == 1)
	studio.connect()
	assert(studio.sessions == 1, "it connected twice")
end

Spec["one that Tart doesn't know has Rojo ask, also when Rojo knows the name, and goes on once somebody is sure"] = function()
	local studio = open(edits(), { before = "game" })
	assert(studio.connect().status == "Asking" and studio.asked == 1 and studio.applied == 0)
	assert(studio.look().changes.edited == 1 and studio.look().before == "game")
	assert(studio.connect({ isSure = true }).status == "Connected" and studio.applied == 1 and studio.sessions == 1)
end

Spec["what only Studio has is never deleted without a question, also where Rojo itself would ask no more"] = function()
	local studio = open(deletes())
	studio.app.knownProjects.game = true
	local now = studio.connect({ isKnown = true })
	assert(now.status == "Asking" and now.changes.deletes[1] == "ServerStorage.Mine (Folder)" and studio.applied == 0, now.status)
	studio.answer("Abort")
	now = studio.look()
	assert(now.status == "Disconnected" and now.failure == "Aborted Rojo sync operation" and now.changes == nil)
end

Spec["one that nobody asked for gives up instead of asking"] = function()
	local studio = open(deletes(), { before = "game" })
	assert(studio.connect({ isKnown = true, isUnasked = true }).status == "Disconnected" and studio.asked == 0 and studio.applied == 0)
end

Spec["Rojo's own reconnect beside it starts no second session"] = function()
	local studio = open(edits(), { before = "game" })
	task.delay(CONNECTS_AFTER / 2, function() studio.app:startSession() end)
	assert(studio.connect({ isKnown = true }).status == "Connected" and studio.sessions == 1, `{studio.sessions} sessions`)
end

Spec["why it couldn't connect is told"] = function()
	assert(open(edits(), { fails = "no server" }).connect().failure == "no server")
	assert(string.find(open(edits(), { lockedBy = "Ada" }).connect().failure, "Ada is syncing this place already", 1, true))
	local unknown = open(edits(), { isUnknown = true }).look()
	assert(unknown.status == "Broken" and string.find(unknown.failure, "its App has no init", 1, true), unknown.failure)
end

return Spec
