--!strict

-- Starts a playtest in which some scripts run replacement Source, so the user can play a
-- candidate fix before it's applied. Studio's copy holds the candidate only while the test copies the
-- place (Playtest/Swap.luau); stopping the playtest is the whole revert.

local Path = require(script.Parent.Parent.Path)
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
		.. "between is undone when Gizmo next loads. Stopping "
		.. 'the playtest (playtest { action = "stop" }, or the user\'s Stop button) is the revert. '
		.. "A playtest already running is stopped and restarted. Batch every script the fix "
		.. "touches into one call; pass the whole Source, not a diff.",
	inputSchema = {
		type = "object",
		properties = {
			scripts = {
				type = "array",
				minItems = 1,
				maxItems = MAX_SCRIPTS,
				items = {
					type = "object",
					properties = {
						script = { type = "string", description = 'Dotted path, like "ServerScriptService.Combat".' },
						source = { type = "string", description = "The complete replacement Source." },
					},
					required = { "script", "source" },
				},
			},
			players = {
				type = "integer",
				description = "Test clients to launch. Defaults to 1 (Play Solo).",
				minimum = 1,
				maximum = 8,
			},
		},
		required = { "scripts" },
	},
	tags = { title = "Try Scripts", destructive = true },
	timeoutMs = 150000,
}

function Tool.Run(arguments: { scripts: { { script: string, source: string } }?, players: number? }): Result
	local scripts = arguments.scripts
	if type(scripts) ~= "table" or #scripts == 0 then
		return Reply.Fail("scripts must be a non-empty array of { script, source }")
	end
	if #scripts > MAX_SCRIPTS then
		return Reply.Fail(`at most {MAX_SCRIPTS} scripts per call`)
	end

	local replacements: { Swap.Replacement } = {}
	for index, entry in scripts do
		if type(entry.source) ~= "string" or entry.source == "" then
			return Reply.Fail(`script {index} needs a source`)
		end
		local instance, why = Path.Resolve(entry.script)
		if not instance then
			return Reply.Fail(why :: string)
		end
		local _, unreadable = Swap.ReadSource(instance)
		if unreadable then
			return Reply.Fail(unreadable)
		end
		table.insert(replacements, { instance = instance, source = entry.source })
	end

	local failure, restarted = Swap.Start(replacements, arguments.players or 1)
	if failure then
		return Reply.Fail(failure)
	end

	return Reply.Text(
		`playtest {if restarted then "restarted" else "running"} with {#replacements} script(s) replaced. The place and disk hold the originals: `
			.. "stopping the playtest is the revert."
	)
end

return Tool
