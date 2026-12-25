--!strict

local Conditions = require(script.Parent.Parent.Playtest.Conditions)
local Reply = require(script.Parent.Parent.Exec.Reply)
local Session = require(script.Parent.Parent.Playtest.Session)

local MAX_PLAYERS = 8
local MAX_LAG_MS = 2000

type Result = Reply.Result

local Tool = {}

Tool.Definition = {
	name = "playtest",
	description = "Starts, stops or reports on a live playtest, and leaves it running between "
		.. "calls. While one is open, run_luau with context server or client runs in it, and "
		.. "run_timeline uses it too. One player gets Play Solo, much "
		.. "quicker to start; two or more a real multiplayer test. start returns once the "
		.. "server and every client are reachable. One playtest per Studio window.",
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
			variables = {
				type = "boolean",
				description = "Errors show locals (1 player), but breakpoints pause a line late, delta can be 0 and break on "
					.. "errors ends off.",
			},
			lag = {
				type = "number",
				description = "ms added to each round trip once all are in. Mobile data: 100, bad: 330.",
				minimum = 0,
				maximum = MAX_LAG_MS,
			},
			device = {
				type = "string",
				description = 'To play on: "phone", "tablet portrait", "console" or a device\'s id.',
			},
		},
		required = { "action" },
	},
	tags = { title = "Playtest", destructive = true },
	-- Launching a server plus clients is slow enough that the default would trip on a cold start.
	timeoutMs = 120000,
}

function Tool.Run(arguments: { action: string?, players: number?, variables: boolean?, lag: number?, device: string? }): Result
	local action = arguments.action

	if action == "status" then
		local running, problem = Session.Running()
		if problem then return Reply.Fail(problem) end
		return Reply.Text(if running then `Running: {running}.` else "No playtest is attached to this window.")
	end

	if action == "stop" then
		local running, problem = Session.Running()
		if problem then return Reply.Fail(problem) end
		if not running then return Reply.Text("No playtest is attached to this window.") end
		local stopFailure: string? = Session.Stop()
		if stopFailure then return Reply.Fail(stopFailure) end
		return Reply.Text("Playtest stopped. Studio is back in Edit mode.")
	end

	if action ~= "start" then
		return Reply.Fail(`action must be start, stop or status -- got "{tostring(action)}"`)
	end

	local players = math.clamp(arguments.players or 1, 1, MAX_PLAYERS)
	local wanted = { lag = arguments.lag, device = arguments.device }
	local failure = Session.Start(players, nil, arguments.variables, wanted)
	if failure then
		return Reply.Fail(failure)
	end

	local noVariables = if arguments.variables then Session.ReadVariables(players) else nil
	local missing = Session.Await(players)
	if missing then
		Session.EndIfCancelled()
		return Reply.Fail(`Playtest started, but {missing}. Studio's Output has any [Tart] warnings.`)
	end
	local problem = Conditions.After(players, wanted)
	if problem then
		Session.Stop()
		return Reply.Fail(problem)
	end
	return Reply.Text(`Playtest started. Server and {players} client(s) are connected.{if noVariables then ` No variables: {noVariables}.` else ""}`)
end

return Tool
