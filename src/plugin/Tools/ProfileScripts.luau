--!strict

-- Says where the running game's time goes. Three measurements over the same window: the script profiler
-- names every Luau function, LibMP reads the MicroProfiler's frames, and breakpoints that never stop count
-- calls and time line ranges. None of them writes to a script or restarts a playtest.
--
-- The edit session makes sure there's a playtest and passes the call on; the live context does the rest.

local RunService = game:GetService("RunService")

local Bridge = require(script.Parent.Parent.Bridge)
local Env = require(script.Parent.Parent.Env)
local Marker = require(script.Parent.Parent.Lib.Marker)
local Profile = require(script.Parent.Parent.Lib.Profile)
local Session = require(script.Parent.Parent.Playtest.Session)

local DEFAULT_SECONDS = 2
local MAX_TARGETS = 8
local MAX_TOTAL_SECONDS = 120

type Result = {
	content: { { type: "text", text: string } },
	isError: boolean?,
}

local Tool = {}

Tool.Definition = {
	name = "profile_scripts",
	description = "Says where the running game's time goes. Two modes, usable together: `observe` "
		.. "watches the game run on its own for N seconds (the real-load baseline -- what actually "
		.. "costs frame time while someone plays), and `targets` hammer specific functions thousands of "
		.. "times with fake data, reporting per-call, allocation-per-call and worst-frame numbers. Both "
		.. "list the Luau functions that took the most time, named and with their line, whether or not "
		.. "you asked about them. With LibMP in the place (installLibMP inserts it) they add the top "
		.. "scopes by self time across every thread, the slowest frames and what filled them, the Luau "
		.. "heap delta, and a .gprx dump for LibMP under Lute. Each target is a `setup` Luau body that "
		.. "runs once in the game's own VM (so require() returns the live module with its real state) and "
		.. "returns the function to hammer. `autoSections` adds an exact call count for every function in "
		.. "a script; `sections` times line ranges inside a function. Both use breakpoints that never "
		.. "stop, so scripts aren't changed and a running playtest isn't restarted; one is started if "
		.. "there's none. Batch: put every function you want numbers for in one call's targets, and for "
		.. "old-vs-new comparisons or anything that also needs setup, output checks or state reads, call "
		.. "gizmo.Profile.Hammer from a run_timeline server event instead so the whole pass is one call. "
		.. "Load the gizmo-optimization skill before using this.",
	inputSchema = {
		type = "object",
		properties = {
			observe = {
				type = "object",
				description = "Capture the game as it runs, no hammering. Drive it yourself (play, or a "
					.. "client timeline event) during the window. Runs before any targets.",
				properties = {
					seconds = {
						type = "number",
						description = "How long to watch. Defaults to 3; 256 frames is the cap.",
						minimum = 0.5,
					},
				},
			},
			autoSections = {
				type = "array",
				description = "Scripts to list function by function: calls, time with and without what each one "
					.. 'calls, and time per call. The fastest way from "this script is slow" to "it\'s this function".',
				items = { type = "string", description = 'Dotted path, like "ServerScriptService.Combat".' },
			},
			targets = {
				type = "array",
				description = "What to hammer. Each runs as its own capture, one after another. Optional when "
					.. "observe is given.",
				minItems = 1,
				maxItems = MAX_TARGETS,
				items = {
					type = "object",
					properties = {
						label = {
							type = "string",
							description = "Scope name in the profiler. Keep it short and unique, like Combat.ResolveHit.",
						},
						setup = {
							type = "string",
							description = "Luau body. Runs once, in the game VM by default, and must `return` the "
								.. "function to call. Build fake arguments here. The function gets the call "
								.. "index (1..calls) as its only argument, so it can vary its data.",
						},
						calls = {
							type = "integer",
							description = "How many calls. Defaults to 500. Stops early when seconds runs out.",
							minimum = 1,
						},
						seconds = {
							type = "number",
							description = "Spread the calls over this long. Defaults to 2 -- the capture only "
								.. "holds frameLimit frames (~2s at 60fps), so longer loads lose their start.",
							minimum = 0.1,
						},
						perFrame = {
							type = "integer",
							description = "Calls per frame before yielding. Defaults to calls / (seconds * 60), "
								.. "which spreads them evenly.",
							minimum = 1,
						},
						warmup = {
							type = "integer",
							description = "Calls thrown away first so lazy init isn't in the numbers. Defaults to 5.",
							minimum = 0,
						},
					},
					required = { "label", "setup" },
				},
			},
			sections = {
				type = "array",
				description = "Line ranges to time: runs, total, average, max and worst frame. Lines are 1-based "
					.. "and inclusive, in the script's current Source. Cover whole statements, and a whole loop "
					.. "rather than part of its body. Runs that yield or return early are counted, not timed.",
				items = {
					type = "object",
					properties = {
						script = { type = "string", description = 'Dotted path, like "ServerScriptService.Combat".' },
						fromLine = { type = "integer", minimum = 1 },
						toLine = { type = "integer", minimum = 1 },
						label = { type = "string" },
					},
					required = { "script", "fromLine", "toLine", "label" },
				},
			},
			where = {
				type = "string",
				description = "Which live context runs the load. Defaults to server.",
				enum = { "server", "client" },
			},
			player = {
				type = "integer",
				description = "Which test client, 1-based, when where is client.",
				minimum = 1,
				maximum = 8,
			},
			vm = {
				type = "string",
				description = "game (default) runs setup in the game's VM, sharing the require cache with the "
					.. "running scripts. plugin runs it in Gizmo's VM with `gizmo` in scope -- fresh module "
					.. "copies, so only for pure functions.",
				enum = { "game", "plugin" },
			},
			frameLimit = {
				type = "integer",
				description = "Frames the profiler keeps, 8-256. Defaults to 128. More frames, bigger dump.",
				minimum = 8,
				maximum = 256,
			},
			top = {
				type = "integer",
				description = "How many scopes to list by self time. Defaults to 15.",
				minimum = 1,
				maximum = 60,
			},
			dump = {
				type = "boolean",
				description = "Write each capture to ~/.gizmo/profiles/<name>-<label>.gprx. Defaults to true.",
			},
			name = {
				type = "string",
				description = "Dump file prefix. Defaults to a timestamp.",
			},
			installLibMP = {
				type = "boolean",
				description = "Insert LibMP from the Creator Store into ReplicatedStorage if it isn't there.",
			},
			players = {
				type = "integer",
				description = "Players for the playtest this starts, if it has to. Defaults to 1.",
				minimum = 1,
				maximum = 8,
			},
		},
	},
	tags = { title = "Profile Scripts", destructive = true },
	timeoutMs = 240000,
}

local function text(body: string, isError: boolean?): Result
	return { content = { { type = "text", text = body } }, isError = isError }
end

local function checkTargets(targets: any, observing: boolean): (string?, number)
	if targets == nil and observing then
		return nil, 0
	end
	if type(targets) ~= "table" or #targets == 0 then
		return "targets must be a non-empty array (or pass observe)", 0
	end
	if #targets > MAX_TARGETS then
		return `at most {MAX_TARGETS} targets per call`, 0
	end
	local total = 0
	for index, target in targets do
		if type(target.label) ~= "string" or target.label == "" then
			return `target {index} needs a label`, 0
		end
		if type(target.setup) ~= "string" or target.setup == "" then
			return `target "{target.label}" needs a setup body`, 0
		end
		total += target.seconds or DEFAULT_SECONDS
	end
	if total > MAX_TOTAL_SECONDS then
		return `the targets add up to {total}s of load; keep it under {MAX_TOTAL_SECONDS}s per call`, 0
	end
	return nil, total
end

local function measure(arguments: any, marker: Profile.Marker?): ({ string }, boolean)
	local observe = arguments.observe
	local parts: { string } = {}
	local failed = false
	if observe then
		local watched = Profile.Observe(observe.seconds, {
			frameLimit = arguments.frameLimit,
			top = arguments.top,
			marker = marker,
			dump = arguments.dump ~= false,
			name = arguments.name,
		})
		table.insert(parts, watched)
	end
	if arguments.targets then
		local body, hammerFailed = Profile.Hammer(arguments.targets, {
			vm = arguments.vm,
			env = Env,
			frameLimit = arguments.frameLimit,
			top = arguments.top,
			dump = arguments.dump,
			name = arguments.name,
			marker = marker,
		})
		table.insert(parts, body)
		failed = hammerFailed
	end
	if Profile.LastBuffer then
		table.insert(
			parts,
			'The last capture is still held here: run_luau with vm = "plugin" in this context can reopen it with '
				.. "gizmo.Profile.Session() and walk it with LibMP."
		)
	end
	return parts, failed
end

-- The playtest half. Everything real is Profile.Hammer, so a timeline event can do the same thing
-- without a tool call per target.
local function capture(arguments: any): Result
	local problem = checkTargets(arguments.targets, arguments.observe ~= nil)
	if problem then
		return text(problem, true)
	end
	local marker: Profile.Marker? = nil
	if arguments.sections or arguments.autoSections then
		local placed, result = pcall(Marker.Place, arguments.autoSections or {}, arguments.sections or {})
		if not placed then return text(tostring(result), true) end
		marker = result
	end

	local ran, parts, failed = pcall(measure, arguments, marker)
	local body = if ran then table.concat(parts, "\n\n") else tostring(parts)
	if marker then
		marker.Remove()
		body ..= if marker.Notice() then `\n\n{marker.Notice()}` else ""
	end
	return text(body, failed or not ran)
end

local function orchestrate(arguments: any): Result
	local problem, totalSeconds = checkTargets(arguments.targets, arguments.observe ~= nil)
	if problem then
		return text(problem, true)
	end
	if arguments.observe then
		totalSeconds += (arguments.observe.seconds or 3)
	end

	local installed = arguments.installLibMP and not Profile.Find()
	if installed then
		local _, why = Profile.Install()
		if why then
			return text(why, true)
		end
	end

	local context = arguments.where or "server"
	local onClient = context == "client"
	local player: number? = if onClient then arguments.player else nil
	local notes: { string } = {}
	local started = false
	if not Session.IsRunning() then
		local failure = Session.Start(math.clamp(arguments.players or 1, player or 1, 8))
		if failure then
			return text(failure, true)
		end
		started = true
		table.insert(notes, 'the playtest is still open -- stop it with playtest { action = "stop" } when you\'re done')
	elseif installed then
		table.insert(notes, "LibMP is in the place now, but the playtest that was already running started without it")
	end
	local notUp = Session.Await(if onClient then 1 else 0, if player then { player } else nil)
	if notUp then
		if started then Session.EndIfCancelled() end
		return text(`the {context} never came up ({notUp})`, true)
	end

	local reached, result = Bridge.Invoke("profile_scripts", {
		context = context,
		player = arguments.player,
		targets = arguments.targets,
		sections = arguments.sections,
		autoSections = arguments.autoSections,
		observe = arguments.observe,
		vm = arguments.vm,
		frameLimit = arguments.frameLimit,
		top = arguments.top,
		dump = arguments.dump,
		name = arguments.name,
	}, totalSeconds + 60)

	if not reached then
		if started then Session.EndIfCancelled() end
		return text(`couldn't run the profile in the {context}: {tostring(result)}`, true)
	end

	local body = {}
	for _, item in result.content or {} do
		if type(item.text) == "string" then
			table.insert(body, item.text)
		end
	end
	if #notes > 0 then
		table.insert(body, `-- {table.concat(notes, "\n-- ")}`)
	end
	return text(table.concat(body, "\n\n"), result.isError == true)
end

function Tool.Run(arguments: any): Result
	if RunService:IsEdit() then
		return orchestrate(arguments)
	end
	return capture(arguments)
end

return Tool
