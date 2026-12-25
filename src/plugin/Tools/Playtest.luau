--!strict

local Arguments = require(script.Parent.Parent.Exec.Arguments)
local Replacement = require(script.Parent.Parent.Playtest.Replacement)
local Reply = require(script.Parent.Parent.Exec.Reply)
local Session = require(script.Parent.Parent.Playtest.Session)
local Swap = require(script.Parent.Parent.Playtest.Swap)

local MAX_PLAYERS = 8
local MAX_LAG_MS = 2000

type Result = Reply.Result

local Tool = {}

Tool.Definition = {
	name = "playtest",
	description = "Starts, stops or reports on a live playtest, one per Studio window, which stays open between calls: "
		.. "run_luau with context server or client, and run_timeline, run in it. One player gets Play Solo, much "
		.. "quicker to start; more a real multiplayer test. start returns once the game can be played on every side.",
	inputSchema = {
		type = "object",
		properties = {
			action = {
				type = "string",
				enum = { "start", "stop", "status" },
			},
			players = {
				type = "integer",
				description = "Test clients. Defaults to 1.",
				minimum = 1,
				maximum = MAX_PLAYERS,
			},
			scripts = {
				type = "array",
				description = "{script, edits: [{old, new}] | source}, changed for this test only. Each `old` is in it once. "
					.. "The place keeps the originals. start restarts a running test, as it was but for what you pass.",
				items = {
					type = "object",
					properties = {
						script = { type = "string" },
						source = { type = "string" },
						edits = { type = "array", items = Arguments.edits.items },
					},
					required = { "script" },
				},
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
			ready = Arguments.ready,
		},
		required = { "action" },
	},
	tags = { title = "Playtest", destructive = true },
	-- Launching a server plus clients is slow enough that the default would trip on a cold start.
	timeoutMs = 120000,
}

function Tool.Run(arguments: {
	action: string?,
	players: number?,
	scripts: { any }?,
	variables: boolean?,
	lag: number?,
	device: string?,
	ready: boolean?,
	-- The start is part of a run, which stops its test again.
	_run: boolean?,
}): Result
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

	local launch: Session.Launch = {
		players = arguments.players,
		wanted = { lag = arguments.lag, device = arguments.device },
		variables = arguments.variables,
		ready = arguments.ready,
	}
	local launched: Swap.Launched
	local changed = ""
	if arguments.scripts then
		local stale: string? = Session.Refresh()
		if stale then return Reply.Fail(stale) end
		launch.refreshed = true
		local replacements, unreadable = Replacement.ReadAll(arguments.scripts)
		if not replacements then return Reply.Fail(unreadable :: string) end
		launched = Swap.Launch(replacements, launch, arguments._run)
		changed = ` It has {#replacements} script(s) changed; the place holds the originals.`
	else
		launched = Session.Launch(launch) :: any
	end
	local problem = launched.problem
	local result = if not problem
		then Reply.Text(`Playtest {if launched.restarted then "restarted" else "started"}. Server and {launched.players} client(s) are connected.{changed}`)
		elseif launched.open then Reply.Fail(`{problem}. It stays open; Studio's Output has any [Tart] warnings.`)
		else Reply.Fail(problem)
	-- The server adds how long it took to be ready, and says it all in words: see bridge/ready.ts.
	result.structuredContent = { open = launched.open, players = launched.players, restarted = launched.restarted, noVariables = launched.noVariables }
	return result
end

return Tool
