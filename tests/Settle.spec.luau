--!strict

-- Log/Settle over a stand-in for Studio's frames, with the real Runner and Scope under it.

local fs = require("@lune/fs")
local luau = require("@lune/luau")
local task = require("@lune/task")

local frames = require("./frames")
local loadPlugin = require("./loadPlugin")

local Spec = {}

type World = any

-- Runs `code` as run_luau would when a message arrives. Returns its log lines, and how many frames after the message.
local function callIn(options: frames.Options, code: (world: World) -> ()): ({ any }, number, World)
	local world = frames(options)
	local globals = { task = world.task }
	local Deadline = loadPlugin("Exec/Deadline", { globals = globals })
	local Scope = loadPlugin("Exec/Scope", { globals = globals })
	local Runner = loadPlugin("Exec/Runner", { globals = globals })
	local Settle = loadPlugin("Log/Settle", {
		modules = { Buffer = world.buffer, Bridge = world.bridge },
		globals = { task = world.task, game = { GetService = function(): any
			return world.runService
		end } },
	})
	world.settle = Settle
	world.log("print", "from before the call")
	world.step()
	local lines: { any }? = nil
	world.arrive(function()
		Scope.Adopt(Scope.Root(Deadline.In(nil), 3))
		local _, logged = Settle.Run(function()
			assert(Scope.Depth() == 3, "the code isn't part of its call any more")
			return Runner.Run(function()
				code(world)
			end, { deadline = Deadline.In(nil) })
		end)
		lines = logged
		coroutine.yield()
		error("the caller was resumed twice")
	end)
	world.step()
	while not lines do
		assert(world.frame < 20, "it never returned")
		world.step()
	end
	local took = world.frame - 2
	world.step()
	world.step()
	assert(world.connections() == 0, "it still listens")
	return lines, took, world
end

local STUDIOS: { [string]: frames.Options } = {
	edit = {},
	editWaitsLast = { waitsLast = true },
	playtest = { playtest = true },
	playtestWaitsLast = { playtest = true, waitsLast = true },
	paused = { playtest = true, paused = true },
}
local CUT_OFF: { [string]: frames.Options } = {
	edit = { noServer = true },
	playtest = { playtest = true, waitsLast = true, noServer = true },
}

local function texts(lines: { any }): string
	local out: { string } = {}
	for _, line in lines do
		table.insert(out, `{line.severity}:{line.text}`)
	end
	return table.concat(out, " ")
end

local function noise(world: World)
	world.log("print", "direct")
	world.log("warn", "careful")
	-- A module of the game's, called by the snippet.
	local function sell()
		world.log("print", "sold")
	end
	sell()
	-- Studio logs the error of a thread that dies.
	world.task.spawn(function()
		local _, problem = pcall(error, "broken", 0)
		world.log("error", problem)
	end)
	local sold = world.event()
	sold:Connect(function()
		world.log("print", "signalled")
		world.task.defer(function()
			world.log("print", "nested")
		end)
	end)
	sold:Fire()
end

local NOISE = "print:direct warn:careful print:sold error:broken print:signalled print:nested"

Spec["code that doesn't wait has every line back in the frame its message came in"] = function()
	for name, studio in STUDIOS do
		local lines, took = callIn(studio, noise)
		assert(texts(lines) == NOISE, `{name}: {texts(lines)}`)
		assert(took == 0, `{name}: took {took} frames`)
	end
end

Spec["a call whose server is gone still gets every line, from the frames that pass"] = function()
	for name, studio in CUT_OFF do
		local lines, took = callIn(studio, noise)
		assert(texts(lines) == NOISE, `{name}: {texts(lines)}`)
		assert(took <= 2, `{name}: took {took} frames`)
	end
end

Spec["a line printed as deep as deferred events may nest is caught"] = function()
	local lines = callIn({}, function(world)
		local function deeper(left: number)
			if left == 0 then return world.log("print", "deep") end
			world.task.defer(deeper, left - 1)
		end
		deeper(10)
	end)
	assert(texts(lines) == "print:deep", texts(lines))
end

-- How it waits, and how many frames later than its message that lets it end.
local WAITS: { [string]: (world: World) -> () } = {
	["an answer from outside"] = function(world)
		world.http()
	end,
	["task.wait"] = function(world)
		world.task.wait()
	end,
	["both"] = function(world)
		world.task.wait()
		world.http()
	end,
	["the other way round"] = function(world)
		world.http()
		world.task.wait()
	end,
	["a deferred thread"] = function(world)
		world.task.defer(coroutine.running())
		coroutine.yield()
	end,
	["a frame signal"] = function(world)
		local caller = coroutine.running()
		local connection: any
		connection = world.runService.Heartbeat:Connect(function()
			connection.Disconnect()
			world.task.spawn(caller)
		end)
		coroutine.yield()
	end,
}

Spec["code that waits has every line back too, at most a frame after it ends"] = function()
	for name, studio in STUDIOS do
		for how, wait in WAITS do
			local endedIn = 0
			local lines, took = callIn(studio, function(world)
				wait(world)
				noise(world)
				endedIn = world.frame - 2
			end)
			assert(texts(lines) == NOISE, `{name}, {how}: {texts(lines)}`)
			assert(took - endedIn <= 1, `{name}, {how}: {took - endedIn} frames after it ended`)
		end
	end
end

Spec["what the code raises is raised once its lines are in"] = function()
	local problem: any = nil
	callIn({}, function(world)
		world.log("print", "x")
		world.task.spawn(function()
			local ok, raised = pcall(world.settle.Run, function()
				error("no money", 0)
			end)
			problem = not ok and raised
		end)
		for _ = 1, 3 do
			world.task.wait()
		end
	end)
	assert(problem == "no money", tostring(problem))
end

local CHECK_PATH = "server/scripts/check-settle.luau"
local LINES_PER_ROUND = 7

-- Runs the live check against a run_luau that prints for real but drops lines matching `lost`.
local function liveCheck(lost: string?): any
	local function tool(_: string, arguments: any): (boolean, string, any)
		local logs: { string } = {}
		local function log(text: string)
			if not lost or not string.find(text, lost, 1, true) then table.insert(logs, `  [print] {text}`) end
		end
		local function call(callback: (...any) -> (), ...: any)
			local ok: boolean, problem: any = pcall(callback, ...)
			if not ok then log(tostring(problem)) end
		end
		local snippet: any = luau.load(arguments.code, {
			environment = {
				print = log,
				warn = log,
				task = { spawn = call, defer = call, wait = function() end },
				require = function(module: any): any return module end,
				gizmo = { state = {}, Tool = function() end, Make = function(): any return log end },
				Instance = { new = function(): any
					local handler: any = nil
					return {
						Event = { Connect = function(_: any, connected: any) handler = connected end },
						Fire = function(_: any, text: string) handler(text) end,
					}
				end },
			},
		} :: any)
		snippet()
		return true, "", { ok = true, value = nil, logs = logs }
	end
	local source: string = `local gizmo = ...\n{fs.readFile(CHECK_PATH)}`
	local check: any = luau.load(source, { debugName = CHECK_PATH, environment = { task = task } } :: any)
	return check({ Tool = tool })
end

function Spec.TheLiveCheckCountsEveryLineInEveryContext()
	local reports: any = liveCheck()
	for _, context in { "server", "client" } do
		local report = reports[context]
		assert(not report.failure, report.failure)
		assert(report.lost == 0, `lost {report.lost}: {table.concat(report.missing, ", ")}`)
		assert(report.rounds == 600 and report.lines == 600 * LINES_PER_ROUND, `expected {report.lines} lines`)
	end
end

function Spec.TheLiveCheckNamesWhatWentMissing()
	local reports: any = liveCheck("settle-server-7-nested")
	assert(reports.server.lost == 1 and reports.client.lost == 0)
	assert(reports.server.missing[1] == "settle-server-7-nested", reports.server.missing[1])
end

Spec["the log keeps a message's context and drops Gizmo's own logpoint lines"] = function()
	local listen: any = nil
	local own = loadPlugin("Log/Buffer", {
		globals = {
			Enum = { MessageType = { MessageOutput = 1, MessageInfo = 2, MessageWarning = 3, MessageError = 4 } },
			game = { GetService = function(): any
				return {
					GetLogHistory = function(self: any): any
						return {
							{ message = `x {self.own}`, messageType = 1, timestamp = 1 },
							{ message = "old", messageType = 1, timestamp = 1, context = { a = 1 } },
						}
					end,
					own = "[Gizmo is watching this line]",
					MessageOut = { Connect = function(_: any, hear: any)
						listen = hear
					end },
				}
			end },
		},
	})
	own.Start()
	listen(own.OWN, 1)
	listen("new", 3, { b = 2 })
	local entries = own.Since(0)
	assert(#entries == 2 and entries[1].text == "old" and entries[1].context.a == 1)
	assert(entries[2].severity == "warn" and entries[2].context.b == 2)
end

return Spec
