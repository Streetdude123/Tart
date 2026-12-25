--!strict

local Arguments = require(script.Parent.Parent.Exec.Arguments)
local Bridge = require(script.Parent.Parent.Bridge)
local Deadline = require(script.Parent.Parent.Exec.Deadline)
local Dispatch = require(script.Parent.Parent.Bridge.Dispatch)
local Failure = require(script.Parent.Parent.Exec.Failure)
local Inject = require(script.Parent.Parent.Exec.Inject)
local Libs = require(script.Parent.Parent.Exec.Libs)
local Pictures = require(script.Parent.Parent.Lib.Pictures)
local Reply = require(script.Parent.Parent.Exec.Reply)
local Runner = require(script.Parent.Parent.Exec.Runner)
local Runtime = require(script.Parent.Parent.Timeline.Runtime)
local Session = require(script.Parent.Parent.Playtest.Session)
local Report = require(script.Parent.Parent.Timeline.Report)
local Scope = require(script.Parent.Parent.Exec.Scope)
local Serialize = require(script.Parent.Parent.Exec.Serialize)

local MAX_PLAYERS = 8
local MAX_DURATION = 60
local MAX_EVENTS = 200

type Result = Reply.Result

local Tool = {}

Tool.Definition = {
	name = "run_timeline",
	description = "Runs a batched test: one list of Luau snippets, each with a time and a context, "
		.. "fired on a shared clock across Studio itself, a real server and real clients, ending in "
		.. "an assertion. Contexts share ctx -- write ctx.thing = 1 anywhere and read ctx.thing "
		.. 'anywhere else, or ctx:Await("thing", 2) to wait for it rather than hope. Every event '
		.. "also gets tart: tart.Tool calls other Tart tools (from the game, only to read or run_luau in the game), tart.Game.Require "
		.. "reads a live module's real state, tart.Remotes watches remote traffic, tart.Exploit "
		.. "replays the game's own remote traffic with its arguments broken and abuses remotes you flag, tart.Bench times a "
		.. "function under load. Client events also "
		.. "get input, for real keys and clicks. Starts its own playtest if one isn't already open.",
	inputSchema = {
		type = "object",
		properties = {
			events = {
				type = "array",
				description = "What happens and when.",
				items = {
					type = "object",
					properties = {
						at = { type = "number", description = "Seconds after the start.", minimum = 0 },
						context = {
							type = "string",
							description = "plugin is Studio's edit session; server and client are the live game.",
							enum = { "plugin", "server", "client" },
						},
						player = {
							type = "integer",
							description = "Which client, 1-based. Client events only; defaults to 1.",
							minimum = 1,
							maximum = MAX_PLAYERS,
						},
						code = {
							type = "string",
							description = "Luau. Runs as a function body with ctx, input and tart in scope.",
						},
						blocking = {
							type = "boolean",
							description = "Hold the schedule until this finishes. For setup steps.",
						},
						label = { type = "string", description = "Name for the log." },
					},
					required = { "at", "context", "code" },
				},
			},
			duration = {
				type = "number",
				description = "Seconds to keep running after the last event, so trailing effects land.",
				minimum = 0,
				maximum = MAX_DURATION,
			},
			players = {
				type = "integer",
				description = "Test clients to launch, if a playtest isn't already open. Defaults to 1.",
				minimum = 1,
				maximum = MAX_PLAYERS,
			},
			assertion = {
				type = "string",
				description = "Luau run in Studio at the end, with ctx in scope. Return true to pass.",
			},
			keepOpen = {
				type = "boolean",
				description = "Leave the playtest running afterwards instead of stopping it.",
			},
			ready = Arguments.ready,
		},
		required = { "events" },
	},
	tags = { title = "Run Timeline", destructive = true },
	timeoutMs = 300000,
}

local function validate(events: any): (number, string?)
	if type(events) ~= "table" or #events == 0 then
		return 0, "events must be a non-empty array"
	end
	if #events > MAX_EVENTS then
		return 0, `that's {#events} events; the cap is {MAX_EVENTS}`
	end

	local longest = 0
	for index, event in events do
		if type(event) ~= "table" then
			return 0, `events[{index}] must be an object`
		end
		if type(event.at) ~= "number" or event.at < 0 then
			return 0, `events[{index}].at must be a number of seconds`
		end
		local context = event.context
		if context ~= "plugin" and context ~= "server" and context ~= "client" then
			return 0, `events[{index}].context must be plugin, server or client`
		end
		if type(event.code) ~= "string" or event.code == "" then
			return 0, `events[{index}].code must be a non-empty string`
		end
		longest = math.max(longest, event.at)
	end
	return longest, nil
end

type Bundle = { context: string, player: number?, origin: string, events: { any } }

-- One bundle per DataModel. A client event names its player, so two clients are two bundles and
-- each one only ever hears about its own events. One that names none is for `default`.
local function split(events: { any }, default: number): { Bundle }
	local parts: { Bundle } = {}
	local byKey: { [string]: Bundle } = {}

	for _, event in events do
		local player = if event.context == "client" then (event.player or default) else nil
		local key = if player then `client{player}` else event.context
		local part = byKey[key]
		if not part then
			local created: Bundle = {
				context = event.context,
				player = player,
				origin = if player then `client {player}` else event.context,
				events = {},
			}
			byKey[key] = created
			table.insert(parts, created)
			part = created
		end
		table.insert((part :: Bundle).events, event)
	end
	return parts
end

-- Run in the edit session, after everything else has stopped, against the context as it finally
-- stands. Keeping it out of the timeline is the point: it judges the run, it isn't part of it.
local function runAssertion(source: string, values: { [string]: any }): (boolean, string)
	local run, problem = Inject.Compile(source, "ctx, input, tart")
	if not run then
		return false, `the assertion didn't compile: {problem}`
	end

	local env = require(script.Parent.Parent.Env)
	local stalled = Libs.Preload(source, Scope.Deadline())
	if stalled then
		return false, `the assertion didn't run: {stalled}`
	end
	local ok, produced = Runner.Run(run, { deadline = Scope.Deadline(), what = "the assertion" }, Runtime.Context("assertion", values), nil, env)
	if not ok then
		return false, `the assertion errored: {Failure.Text(produced)}`
	end
	if produced == true then
		return true, "assertion passed"
	end
	return false, `assertion returned {Serialize.Render(produced)}`
end

function Tool.Run(arguments: {
	events: any,
	duration: number?,
	players: number?,
	assertion: string?,
	keepOpen: boolean?,
}, call: Dispatch.Call): (Result, { [string]: any }?)
	local longest, problem = validate(arguments.events)
	if problem then
		return Reply.Fail(problem)
	end

	local needsGame = false
	local clients = 0
	local named: { number } = {}
	for _, event in arguments.events do
		needsGame = needsGame or event.context ~= "plugin"
		if event.context ~= "client" then continue end
		clients = 1
		if event.player and not table.find(named, event.player) then table.insert(named, event.player) end
	end

	-- Started only if the payload actually needs a running game, and stopped again only if this
	-- call is what started it. A playtest someone else opened stays open.
	local weStarted = false
	local reused: string? = nil
	if needsGame then
		reused = Session.Running()
		if reused then
			clients = math.max(clients, arguments.players or 0)
		else
			local failure = Session.Start(math.clamp(math.max(arguments.players or 1, table.unpack(named)), 1, MAX_PLAYERS))
			if failure then
				return Reply.Fail(failure)
			end
			weStarted = true
		end
	end

	local function finish(result: Result): Result
		if weStarted and not arguments.keepOpen then
			local stopFailure: string? = Session.Stop()
			if stopFailure then
				result.content[1].text ..= `\n{stopFailure}`
				result.isError = true
			end
		end
		return result
	end

	local default = 1
	if needsGame then
		local shortfall, player = Session.Await(clients, named)
		if shortfall and reused then
			return Reply.Text(
				`the open playtest hasn't got what this timeline needs: {shortfall}. `
					.. `It is {reused}. Stop it and run this again to get a fresh one.`,
				true
			)
		elseif shortfall then
			return finish(Reply.Fail(`the playtest started, but {shortfall}`))
		end
		default = player or 1
	end
	local parts = split(arguments.events, default)
	local pictures = { batchId = Pictures.NewId() }

	if not Bridge.CtxClear() then return finish(Reply.Fail("could not reset timeline context")) end
	-- The tail runs past the last event, so the two add up rather than the payload having to state
	-- a duration longer than its own schedule.
	local duration = longest + math.clamp(arguments.duration or 1, 0, MAX_DURATION)

	local running = 0
	local failures: { string } = {}
	local failed: { string } = {}
	for _, part in parts do
		running += 1
		Scope.Task.spawn(function()
			local reached, result = Bridge.Invoke("timeline_part", {
				context = part.context,
				player = part.player,
				origin = part.origin,
				events = part.events,
				duration = duration,
				sheet = pictures.batchId,
			}, duration + 60)

			if not reached then
				table.insert(failed, part.origin)
				table.insert(failures, `{part.origin}: {tostring(result)}`)
			elseif result.isError then
				table.insert(failed, part.origin)
				-- The event that failed already left a note saying which and why.
				if result.content[1].text ~= "event failed" then
					table.insert(failures, `{part.origin}: {result.content[1].text}`)
				end
			end
			running -= 1
		end)
	end

	-- Each invoke has its own limit, so this always ends.
	while running > 0 do
		if Deadline.Passed(call.deadline) then
			return finish(Reply.Fail("the timeline was cancelled, or out of time, before every context finished")), pictures
		end
		task.wait()
	end

	local snapshot = Bridge.CtxSnapshot()
	if not snapshot then return finish(Reply.Fail("could not read timeline context")) end
	for _, failure in failures do
		table.insert(snapshot.notes, failure)
	end

	local passed, verdict = true, "no assertion"
	if #failed > 0 then
		passed, verdict = false, `{table.concat(failed, ", ")} failed`
	elseif arguments.assertion then
		passed, verdict = runAssertion(arguments.assertion, snapshot.values)
	end

	return finish(Reply.Text(Report.Render(passed, verdict, snapshot, reused, Serialize.Render), not passed)), pictures
end

return Tool
