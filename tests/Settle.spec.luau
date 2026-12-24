--!strict

-- Log/Settle against a stand-in scheduler: one pass of deferred work, then the server's reply, then the
-- frame. It reads back what had been recorded when Settle returned, and what ended the wait.

local fs = require("@lune/fs")
local luau = require("@lune/luau")
local serde = require("@lune/serde")

local Serialize = require("../src/plugin/Exec/Serialize")
local loadPlugin = require("./loadPlugin")

local Spec = {}

type Outcome = { recorded: { string }, frames: number, pings: number, printedBeforePing: number, finishedAfterOneReply: boolean }

local function resume(target: any, ...: any): thread
	local thread: thread = if type(target) == "function" then coroutine.create(target) else target
	local ok: boolean, problem: any = coroutine.resume(thread, ...)
	assert(ok, problem)
	return thread
end

-- `reply` is what the server's answer does to the ping: resumes it with a value, or never comes.
local function settleAfter(snippet: (task: any, print: (text: string) -> ()) -> (), ping: () -> boolean, reply: boolean?): Outcome
	local deferred: { thread } = {}
	local nextFrame: { thread } = {}
	local awaitingReply: { thread } = {}
	local printed: { string } = {}
	local recorded: { string } = {}
	local outcome: Outcome = { recorded = {}, frames = 0, pings = 0, printedBeforePing = 0, finishedAfterOneReply = false }
	local finished: boolean = false

	local fakeTask = {
		spawn = resume,
		defer = function(target: any)
			table.insert(deferred, if type(target) == "function" then coroutine.create(target) else target)
		end,
		wait = function()
			table.insert(nextFrame, coroutine.running())
			coroutine.yield()
		end,
	}
	local settle = loadPlugin("Log/Settle", {
		modules = {
			Bridge = {
				Ping = function(): boolean
					outcome.pings += 1
					if outcome.pings == 1 then outcome.printedBeforePing = #printed end
					if reply ~= nil then
						table.insert(awaitingReply, coroutine.running())
						return coroutine.yield()
					end
					return ping()
				end,
			},
		},
		globals = { task = fakeTask, coroutine = coroutine, pcall = pcall },
	})

	local function runDeferred()
		while #deferred > 0 do
			resume(table.remove(deferred, 1))
		end
	end
	-- MessageOut: what was printed reaches the buffer only once every thread has yielded.
	local function record()
		runDeferred()
		table.move(printed, 1, #printed, #recorded + 1, recorded)
		table.clear(printed)
	end
	local function resumeAll(threads: { thread }, ...: any)
		local due: { thread } = table.clone(threads)
		table.clear(threads)
		for _, thread in due do
			resume(thread, ...)
		end
		record()
	end

	resume(function()
		snippet(fakeTask, function(text: string)
			table.insert(printed, text)
		end)
		settle.Wait()
		outcome.recorded = table.clone(recorded)
		finished = true
		coroutine.yield()
		error("the caller was resumed twice")
	end)
	record()
	resumeAll(awaitingReply, reply)
	outcome.finishedAfterOneReply = finished
	resumeAll(awaitingReply, reply)
	while not finished do
		assert(outcome.frames < 3, "Settle never returned")
		outcome.frames += 1
		resumeAll(nextFrame)
	end
	-- Whichever side lost the race still finishes, and must not resume the caller again.
	resumeAll(nextFrame)
	resumeAll(awaitingReply, true)
	return outcome
end

local function neverCalled(): boolean
	error("the reply decides")
end

local function expect(outcome: Outcome, recorded: string, frames: number, pings: number?)
	local got: string = table.concat(outcome.recorded, " ")
	assert(got == recorded, `recorded "{got}", expected "{recorded}"`)
	assert(outcome.frames == frames, `took {outcome.frames} frames, expected {frames}`)
	assert(outcome.pings == (pings or 1), `sent {outcome.pings} pings`)
	assert(not outcome.finishedAfterOneReply, "one reply ended the wait")
	-- A ping sent before deferred work has printed was measured to miss that work's output.
	assert(outcome.printedBeforePing >= 2, `pinged after {outcome.printedBeforePing} of the first two lines`)
end

local function printNested(task: any, print: (text: string) -> ())
	print("direct")
	task.defer(function()
		print("deferred")
		task.defer(function()
			print("nested")
			task.defer(function()
				print("deepest")
			end)
		end)
	end)
end

function Spec.TwoRepliesEndTheWaitWithoutAFrame()
	expect(settleAfter(printNested, neverCalled, true), "direct deferred nested deepest", 0, 2)
end

function Spec.AnOlderServersRefusalWaitsTwoFrames()
	expect(settleAfter(printNested, neverCalled, false), "direct deferred nested deepest", 2)
end

function Spec.NoWebsocketWaitsTwoFrames()
	expect(settleAfter(printNested, function(): boolean
		return false
	end), "direct deferred nested deepest", 2)
end

function Spec.AFailedSendWaitsTwoFrames()
	expect(settleAfter(printNested, function(): boolean
		error("the socket is closing")
	end), "direct deferred nested deepest", 2)
end

function Spec.ASilentServerWaitsTwoFrames()
	expect(settleAfter(printNested, function(): boolean
		return coroutine.yield()
	end), "direct deferred nested deepest", 2)
end

-- A connected Bridge whose server accepts the hello, then answers every request with `answer`.
local function connectedBridge(role: string, answer: any): (any, { string })
	local asked: { string } = {}
	local handlers: { [string]: (...any) -> () } = {}
	local function respond(raw: string): string?
		local message: any = serde.decode("json", raw)
		local reply: any = { jsonrpc = "2.0", id = message.id }
		if message.method == "session/hello" then
			reply.result = { ok = true, peerIndex = 0 }
		else
			table.insert(asked, message.method)
			for key: string, value: any in answer do
				reply[key] = value
			end
		end
		return serde.encode("json", reply)
	end
	local socket: any = setmetatable({
		Send = function(_: any, raw: string)
			handlers.reply = function()
				handlers.MessageReceived(respond(raw))
			end
		end,
	}, {
		__index = function(_: any, event: string): any
			return {
				Connect = function(_: any, handler: (...any) -> ())
					handlers[event] = handler
				end,
			}
		end,
	})
	local http = {
		GenerateGUID = function(): string
			return "session"
		end,
		JSONEncode = function(_: any, value: any): string
			return serde.encode("json", value)
		end,
		JSONDecode = function(_: any, raw: string): any
			return serde.decode("json", raw)
		end,
		CreateWebStreamClient = function(): any
			return socket
		end,
		RequestAsync = function(_: any, request: any): any
			if request.Method == "GET" then return coroutine.yield() end
			return { StatusCode = 200, Body = serde.encode("json", { messages = { respond(request.Body) } }) }
		end,
	}
	local bridge = loadPlugin("Bridge/init", {
		modules = {
			ContextStore = {},
			Dispatch = {},
			PlaceIdentity = {
				For = function(): (string, string)
					return "1", "Place"
				end,
			},
			Registry = { definitions = {}, Collect = function() end },
			Serialize = Serialize,
			Wire = loadPlugin("Bridge/Wire", { modules = { Serialize = Serialize } }),
		},
		globals = {
			task = { spawn = resume, delay = function() end },
			time = os.clock,
			game = {
				PlaceId = 1,
				Name = "Place",
				GetService = function(): any
					return http
				end,
			},
			Enum = { WebStreamClientType = {} },
			warn = error,
		},
	})
	bridge.Init({}, {})
	bridge.Connect("1", "token", { role = role })
	if handlers.Opened then
		handlers.Opened()
		handlers.reply()
	end
	bridge.answer = function()
		handlers.reply()
	end
	return bridge, asked
end

local function pingOver(role: string, answer: any): (any, { string })
	local bridge: any, asked: { string } = connectedBridge(role, answer)
	local answered: any = nil
	resume(function()
		answered = bridge.Ping()
	end)
	if answered == nil then bridge.answer() end
	return answered, asked
end

function Spec.PingIsTrueOnlyWhenTheServerKnowsIt()
	assert(pingOver("client", { result = { ok = true } }) == true, "an answered ping wasn't true")
	assert(pingOver("client", { error = { code = -32601, message = "unknown method" } }) == false, "a refusal passed")
end

function Spec.PingSendsNothingOverHttp()
	local answered: any, asked: { string } = pingOver("server", { result = { ok = true } })
	assert(answered == false and #asked == 0, `answered {answered} after {#asked} requests`)
end

local CHECK_PATH = "server/scripts/check-settle.luau"
local LINES_PER_ROUND = 1 + 40 + 1 + 1 + 3

-- Runs the live check against a run_luau that prints for real but drops lines matching `lost`.
local function liveCheck(lost: string?): any
	local function runLuau(_: string, arguments: any): (boolean, string, any)
		local logs: { string } = {}
		local function log(text: string)
			if not lost or not string.find(text, lost, 1, true) then table.insert(logs, `  [print] {text}`) end
		end
		local function call(callback: () -> ())
			local ok: boolean, problem: any = pcall(callback)
			if not ok then log(tostring(problem)) end
		end
		local snippet: any = luau.load(arguments.code, {
			environment = { print = log, task = { spawn = call, defer = call } },
		} :: any)
		snippet()
		return true, "", { ok = true, value = nil, logs = logs }
	end
	local source: string = `local gizmo = ...\n{fs.readFile(CHECK_PATH)}`
	local check: any = luau.load(source, { debugName = CHECK_PATH } :: any)
	return check({ Tool = runLuau })
end

function Spec.TheLiveCheckCountsEveryLine()
	local report: any = liveCheck()
	assert(report.lost == 0, `lost {report.lost}`)
	assert(report.lines == report.rounds * LINES_PER_ROUND, `expected {report.lines} lines`)
end

function Spec.TheLiveCheckNamesWhatWentMissing()
	local report: any = liveCheck("nested-1-")
	assert(report.lost == 3, `lost {report.lost}`)
	assert(report.cases.nested.lost == 3 and report.cases.direct.lost == 0, "blamed the wrong case")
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
