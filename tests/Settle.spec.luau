--!strict

-- Log/Settle against a stand-in scheduler: one pass of deferred work, then the server's reply, then the
-- frame. It reads back what had been recorded when Settle returned, and what ended the wait.

local fs = require("@lune/fs")
local luau = require("@lune/luau")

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
