--!strict

local Session = require(script.Parent.Parent.Playtest.Session)

local MAX_PLAYERS = 8
-- A solo test attaches in a second or two; a cold launch of 8 clients runs close to a minute.
local SOLO_BOOT = 20
local MULTIPLAYER_BOOT = 90

type Result = {
	content: { { type: "text", text: string } },
	isError: boolean?,
}

local Tool = {}

Tool.Definition = {
	name = "playtest",
	description = "Starts, stops or reports on a live playtest, and leaves it running between "
		.. "calls. While one is open, run_luau with context server or client runs inside the real "
		.. "game instead of paying to start one each time, and run_timeline uses it rather than "
		.. "launching its own. One player gets Play Solo, which is much quicker to start; two or "
		.. "more gets a real multiplayer test. start returns once the server and every client are "
		.. "reachable, so the next call can target them. One playtest per Studio window.",
	inputSchema = {
		type = "object",
		properties = {
			action = {
				type = "string",
				description = "start opens a playtest, stop ends it, status says what's running.",
				enum = { "start", "stop", "status" },
			},
			players = {
				type = "integer",
				description = "How many test clients to launch. Defaults to 1, max 8.",
				minimum = 1,
				maximum = MAX_PLAYERS,
			},
		},
		required = { "action" },
	},
	tags = { title = "Playtest", destructive = true },
	-- Launching a server plus clients is slow enough that the default would trip on a cold start.
	timeoutMs = 120000,
}

local function text(body: string, isError: boolean?): Result
	return { content = { { type = "text", text = body } }, isError = isError }
end

function Tool.Run(arguments: { action: string?, players: number? }): Result
	local action = arguments.action

	if action == "status" then
		local running = Session.Running()
		return text(if running then `Running: {running}.` else "No playtest is attached to this window.")
	end

	if action == "stop" then
		if not Session.IsRunning() then
			return text("No playtest is attached to this window.")
		end
		local stopFailure: string? = Session.Stop()
		if stopFailure then return text(stopFailure, true) end
		return text("Playtest stopped. Studio is back in Edit mode.")
	end

	if action ~= "start" then
		return text(`action must be start, stop or status -- got "{tostring(action)}"`, true)
	end

	local players = math.clamp(arguments.players or 1, 1, MAX_PLAYERS)
	local failure = Session.Start(players)
	if failure then
		return text(failure, true)
	end

	local missing = Session.Await(players, if players == 1 then SOLO_BOOT else MULTIPLAYER_BOOT)
	if missing then
		return text(`Playtest started, but {missing}. Studio's Output has any [Gizmo] warnings.`, true)
	end
	return text(`Playtest started. Server and {players} client(s) are connected.`)
end

return Tool
