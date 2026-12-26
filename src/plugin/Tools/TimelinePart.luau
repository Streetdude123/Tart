--!strict

-- Plumbing: the half of run_timeline that runs inside one DataModel. Tagged internal, so it never
-- shows up in the tool list -- run_timeline invokes it once per context, and the server routes
-- each call to the right place.

local RunService = game:GetService("RunService")

local Bridge = require(script.Parent.Parent.Bridge)
local Deadline = require(script.Parent.Parent.Exec.Deadline)
local GameVm = require(script.Parent.Parent.Exec.GameVm)
local Libs = require(script.Parent.Parent.Exec.Libs)
local Reply = require(script.Parent.Parent.Exec.Reply)
local Scope = require(script.Parent.Parent.Exec.Scope)
local Settle = require(script.Parent.Parent.Log.Settle)
local Wire = require(script.Parent.Parent.Exec.Wire)
local Part = require(script.Parent.Parent.Timeline.Part)

local MAX_LOG_LINES = 60
-- For everything before the first event: reaching the game and loading libraries.
local PREPARE_SECONDS = 10
-- Well within the time a call may go without a sign of life.
local TELL_SECONDS = 5

type Result = Reply.Result

local Tool = {}

Tool.Definition = {
	name = "timeline_part",
	description = "Internal. Runs one context's share of a timeline.",
	inputSchema = {
		type = "object",
		properties = {
			events = { type = "array", items = { type = "object" } },
			duration = { type = "number" },
			parts = { type = "integer" },
			origin = { type = "string" },
			context = { type = "string", enum = { "plugin", "server", "client" } },
			player = { type = "integer", minimum = 1 },
		},
		required = { "events" },
	},
	tags = { title = "Timeline Part", internal = true },
	timeoutMs = 300000,
}

local partsInGame = 0

-- Keys rather than values, so what crosses is the latest and a late item can't undo a newer one.
local news = Wire.Queue(function(key: string)
	GameVm.Call(Deadline.In(PREPARE_SECONDS), "Learn", key, Bridge.CtxRead(key))
end)

Bridge.OnContext(function(key: string)
	if partsInGame > 0 then news.Push(key) end
end)

local function runInGame(request: Part.Request, prepare: Deadline.Deadline): (boolean, string, any, number?)
	partsInGame += 1
	local ok: boolean, succeeded: any, report: any, returned: any, overAt: any = pcall(function(): ...any
		GameVm.Call(prepare, "Seed", Bridge.CtxValues())
		news.Drained()
		request.prepare = Deadline.Send(prepare)
		return GameVm.Call(Scope.Deadline(), "RunPart", request)
	end)
	partsInGame -= 1
	if not ok then error(succeeded, 0) end
	return succeeded, report, returned, overAt
end

type Arguments = { events: any, duration: number?, parts: number?, origin: string? }

local function runEvents(arguments: Arguments): Result
	local events = arguments.events
	if type(events) ~= "table" then
		return Reply.Fail("events must be an array")
	end

	local prepare = Deadline.Within(Scope.Deadline(), PREPARE_SECONDS)
	local request: Part.Request = {
		events = events,
		duration = arguments.duration,
		parts = arguments.parts,
		origin = arguments.origin or Bridge.Connection().role,
		prepare = Deadline.Send(prepare),
	}
	local function note(text: string)
		Bridge.CtxNote(`[{request.origin}] {text}`)
	end

	local startedAt = os.clock()
	local telling = Scope.Task.spawn(function()
		while true do
			task.wait(TELL_SECONDS)
			Bridge.Tell(os.clock() - startedAt, `the timeline is at {math.round(os.clock() - startedAt)}s`)
		end
	end)
	local outcome, logged, gone = Settle.Run(function(): { succeeded: boolean, report: string, returned: any, overAt: number? }
		local called: boolean, succeeded: any, report: any, returned: any, overAt: any =
			pcall(if RunService:IsEdit() then Part.Run else runInGame, request, prepare)
		return if called
			then { succeeded = succeeded, report = report, returned = returned, overAt = overAt }
			else { succeeded = false, report = tostring(succeeded), returned = nil }
	end)
	task.cancel(telling)

	-- Output goes back as context notes rather than in this reply, because run_timeline reads the
	-- context and never sees the individual replies.
	if gone > 0 then note(`... {gone} earlier lines of output are lost`) end
	for index, entry in logged do
		if index > MAX_LOG_LINES then
			note(`... and {#logged - MAX_LOG_LINES} more lines of output`)
			break
		end
		note(`[{entry.severity}] {entry.text}{if entry.locals then `\n    {entry.locals}` else ""}`)
	end

	local result = Reply.Text(outcome.report, not outcome.succeeded)
	result.structuredContent = { returned = outcome.returned, overAt = outcome.overAt }
	return result
end

function Tool.Run(arguments: Arguments & Libs.Shipped): Result
	return Libs.Answer(arguments, function()
		return runEvents(arguments)
	end)
end

return Tool
