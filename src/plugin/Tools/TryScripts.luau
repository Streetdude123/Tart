--!strict

-- Starts a playtest in which some scripts run replacement Source, so the user can play a
-- candidate fix before it's applied. Studio's copy holds the candidate only while the test copies the
-- place (Playtest/Swap.luau); stopping the playtest is the whole revert.

local Arguments = require(script.Parent.Parent.Exec.Arguments)
local Replacement = require(script.Parent.Parent.Playtest.Replacement)
local Reply = require(script.Parent.Parent.Exec.Reply)
local Swap = require(script.Parent.Parent.Playtest.Swap)

local MAX_SCRIPTS = 16

type Result = Reply.Result

local Tool = {}

Tool.Definition = {
	name = "try_scripts",
	description = "Starts a playtest that runs the Source you pass in place of the named scripts -- "
		.. "for handing the user a candidate fix to play before anything is applied. The swap "
		.. "lasts only while the playtest copies the place, under a second for one player, and a crash in "
		.. "between is undone when Tart next loads. Stopping "
		.. 'the playtest (playtest { action = "stop" }, or the user\'s Stop button) is the revert. '
		.. "A playtest already running is stopped and restarted. Batch every script the fix "
		.. "touches into one call, each as its whole `source` or as `edits` to it.",
	inputSchema = {
		type = "object",
		properties = {
			scripts = {
				type = "array",
				minItems = 1,
				maxItems = MAX_SCRIPTS,
				items = {
					type = "object",
					properties = { script = Arguments.script, source = Arguments.source, edits = Arguments.edits },
					required = { "script" },
				},
			},
			players = {
				type = "integer",
				description = "Test clients to launch. Defaults to 1 (Play Solo).",
				minimum = 1,
				maximum = 8,
			},
			ready = Arguments.ready,
		},
		required = { "scripts" },
	},
	tags = { title = "Try Scripts", destructive = true },
	timeoutMs = 150000,
}

function Tool.Run(arguments: { scripts: { any }?, players: number?, ready: boolean? }): Result
	local scripts = arguments.scripts
	if type(scripts) ~= "table" or #scripts == 0 then
		return Reply.Fail("scripts must be a non-empty array of { script, source } or { script, edits }")
	end
	if #scripts > MAX_SCRIPTS then
		return Reply.Fail(`at most {MAX_SCRIPTS} scripts per call`)
	end

	local replacements: { Swap.Replacement } = {}
	for _, entry in scripts do
		local replacement, problem = Replacement.Read(entry)
		if not replacement then return Reply.Fail(problem :: string) end
		table.insert(replacements, replacement)
	end

	local failure, restarted = Swap.Start(replacements, { players = arguments.players, ready = arguments.ready })
	if failure then
		return Reply.Fail(failure)
	end

	return Reply.Text(
		`playtest {if restarted then "restarted" else "running"} with {#replacements} script(s) replaced. The place and disk hold the originals: `
			.. "stopping the playtest is the revert."
	)
end

return Tool
