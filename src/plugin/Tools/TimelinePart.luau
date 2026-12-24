--!strict

-- Plumbing: the half of run_timeline that runs inside one DataModel. Tagged internal, so it never
-- shows up in the tool list -- run_timeline invokes it once per context, and the server routes
-- each call to the right place.

local RunService = game:GetService("RunService")

local Bridge = require(script.Parent.Parent.Bridge)
local Buffer = require(script.Parent.Parent.Log.Buffer)
local Deadline = require(script.Parent.Parent.Exec.Deadline)
local GameVm = require(script.Parent.Parent.Exec.GameVm)
local Libs = require(script.Parent.Parent.Exec.Libs)
local Settle = require(script.Parent.Parent.Log.Settle)
local Wire = require(script.Parent.Parent.Exec.Wire)
local Part = require(script.Parent.Parent.Timeline.Part)

local MAX_LOG_LINES = 60
-- For everything before the first event: reaching the game and loading libraries.
local PREPARE_SECONDS = 10

type Result = {
	content: { { type: "text", text: string } },
	structuredContent: { [string]: any }?,
	isError: boolean?,
}

local Tool = {}

Tool.Definition = {
	name = "timeline_part",
	description = "Internal. Runs one context's share of a timeline.",
	inputSchema = {
		type = "object",
		properties = {
			events = { type = "array", items = { type = "object" } },
			duration = { type = "number" },
			origin = { type = "string" },
			context = { type = "string", enum = { "plugin", "server", "client" } },
			player = { type = "integer", minimum = 1 },
		},
		required = { "events" },
	},
	tags = { title = "Timeline Part", internal = true },
	timeoutMs = 300000,
}

-- What this DataModel has heard of the timeline context, for a part that starts after it was written.
local contextValues: { [string]: any } = {}
local partsInGame = 0

-- Ordered, so the game never ends up holding the older of two values.
local news = Wire.Queue(function(packed: string)
	GameVm.Call(Deadline.In(PREPARE_SECONDS), "Learn", Wire.Unpack(packed))
end)

Bridge.OnContext(function(key: string?, value: any)
	if key == nil then
		table.clear(contextValues)
	else
		contextValues[key] = value
	end
	if partsInGame > 0 then news.Push(Wire.Pack(key, value)) end
end)

local function runInGame(request: Part.Request, prepare: Deadline.Deadline): (boolean, string)
	partsInGame += 1
	local ok: boolean, succeeded: any, report: any = pcall(function(): ...any
		news.Push(Wire.Pack(nil))
		for key, value in contextValues do
			news.Push(Wire.Pack(key, value))
		end
		news.Drained()
		request.prepare = Deadline.Send(prepare)
		return GameVm.Call(prepare, "Timeline", request)
	end)
	partsInGame -= 1
	if not ok then error(succeeded, 0) end
	return succeeded, report
end

local function runEvents(arguments: { events: any, duration: number?, origin: string? }): Result
	local events = arguments.events
	if type(events) ~= "table" then
		return { content = { { type = "text", text = "events must be an array" } }, isError = true }
	end

	local prepare = Deadline.In(PREPARE_SECONDS)
	local cursor = Buffer.written
	local request: Part.Request = {
		events = events,
		duration = arguments.duration,
		origin = arguments.origin or Bridge.Connection().role,
		prepare = Deadline.Send(prepare),
	}
	local function note(text: string)
		Bridge.CtxNote(`[{request.origin}] {text}`)
	end

	local called: boolean, succeeded: any, report: any = pcall(if RunService:IsEdit() then Part.Run else runInGame, request, prepare)
	if not called then
		return { content = { { type = "text", text = tostring(succeeded) } }, isError = true }
	end

	-- Output goes back as context notes rather than in this reply, because run_timeline reads the
	-- context and never sees the individual replies.
	Settle.Wait()
	local logged = Buffer.Since(cursor)
	for index, entry in logged do
		if index > MAX_LOG_LINES then
			note(`... and {#logged - MAX_LOG_LINES} more lines of output`)
			break
		end
		note(`[{entry.severity}] {entry.text}`)
	end

	return { content = { { type = "text", text = report } }, isError = not succeeded }
end

function Tool.Run(arguments: {
	events: any,
	duration: number?,
	origin: string?,
	_libs: { [string]: Libs.LibPayload }?,
	_libsDeleted: { string }?,
}): Result
	Libs.Sync(arguments._libs, arguments._libsDeleted)
	local result = runEvents(arguments)
	-- Tells the server these libraries arrived; a plugin that ignores them never says so.
	if arguments._libs or arguments._libsDeleted then
		result.structuredContent = { libsSynced = true }
	end
	return result
end

return Tool
