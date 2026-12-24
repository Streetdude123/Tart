--!strict

-- The one step that changes the game, with a net under it: write the script's file on disk, wait
-- for Rojo to carry it into Studio, start a fresh playtest with the previous version planted next
-- to it, run the caller's check in the game VM, and put the old file back if anything failed.
--
-- Everything before this in the loop was reversible by stopping a playtest. This is reversible
-- by the same tool, automatically, which is what lets it run unattended.

local Bridge = require(script.Parent.Parent.Bridge)
local Deadline = require(script.Parent.Parent.Exec.Deadline)
local Path = require(script.Parent.Parent.Path)
local Scope = require(script.Parent.Parent.Exec.Scope)
local Session = require(script.Parent.Parent.Playtest.Session)
local Swap = require(script.Parent.Parent.Playtest.Swap)

local SYNC_TIMEOUT = 20
local PREVIOUS_PREFIX = "__GIZMO_Previous_"

type Result = {
	content: { { type: "text", text: string } },
	isError: boolean?,
}

local Tool = {}

Tool.Definition = {
	name = "apply_fix",
	description = "Applies a candidate to the real script: writes the file Rojo syncs it from, waits "
		.. "for Studio to pick it up, restarts the playtest, and runs your `check` in the game VM "
		.. "with the previous version available as ServerStorage.__GIZMO_Previous_<Name> for an "
		.. "Equiv.Check against the live one. If the sync never lands, the check errors or returns "
		.. "anything but true, or the server logs an error, the old file is written back and the "
		.. "reply says why. On success the playtest stays up running the applied code -- hand it to "
		.. "the user. Only call this after the user has said yes.",
	inputSchema = {
		type = "object",
		properties = {
			script = { type = "string", description = 'Dotted path, like "ServerScriptService.Combat".' },
			source = { type = "string", description = "The complete new Source." },
			check = {
				type = "string",
				description = "Luau body run in the game VM after the restart. Return true to pass; "
					.. "anything else (a string, an Equiv result's text) fails and reverts. "
					.. "`require(game.ServerStorage.__GIZMO_Previous_<Name>)` is the old module; "
					.. "`gizmo.Equiv.Check` compares the two. Optional but strongly encouraged.",
			},
			players = {
				type = "integer",
				minimum = 1,
				maximum = 8,
				description = "Players for the playtest. Defaults to 1.",
			},
		},
		required = { "script", "source" },
	},
	tags = { title = "Apply Fix", destructive = true },
	timeoutMs = 240000,
}

local function text(body: string, isError: boolean?): Result
	return { content = { { type = "text", text = body } }, isError = isError }
end

local function normalise(source: string): string
	return (source:gsub("\r\n", "\n"):gsub("%s+$", ""))
end

-- Rojo pushes disk changes into Studio on its own clock; this is the only way to know it did.
local function waitForSync(instance: Instance, wanted: string): boolean
	local target = normalise(wanted)
	local deadline = Deadline.Within(Scope.Deadline(), SYNC_TIMEOUT)
	repeat
		local current = Swap.ReadSource(instance)
		if current and normalise(current) == target then
			return true
		end
		task.wait(0.5)
	until Deadline.Passed(deadline)
	return false
end

local function writeFile(path: string, className: string, source: string): (boolean, any)
	return Bridge.Request("source/write", { path = path, className = className, source = source }, 15)
end

function Tool.Run(arguments: { script: string?, source: string?, check: string?, players: number? }): Result
	if type(arguments.script) ~= "string" or type(arguments.source) ~= "string" or arguments.source == "" then
		return text("apply_fix needs script and source", true)
	end
	local instance, why = Path.Resolve(arguments.script :: string)
	if not instance then
		return text(why :: string, true)
	end
	local before, unreadable = Swap.ReadSource(instance)
	if not before then
		return text(unreadable :: string, true)
	end

	local written, reply = writeFile(instance:GetFullName(), instance.ClassName, arguments.source :: string)
	if not written then
		return text(`couldn't write the file: {tostring(reply)}`, true)
	end
	local file: string = reply.file
	local previousOnDisk: string = reply.previous

	local restartedAt: number? = nil
	local function putBack(): string
		local restored, failure = writeFile(instance:GetFullName(), instance.ClassName, previousOnDisk)
		local note = if restored
			then `{file} is back to what it was`
			else `AND the revert failed ({tostring(failure)}) -- {file} holds the candidate, restore it by hand`
		-- Until then, any playtest that is up is the user's own.
		local stopFailure: string? = if restartedAt then Session.Stop() else nil
		if stopFailure then
			note ..= `\n{stopFailure}`
		end
		return note
	end
	-- The candidate stays only if this call gets to the end and says so.
	local keepApplied = Scope.Cleanup(putBack)
	local function revert(reason: string): Result
		keepApplied()
		return text(`NOT applied: {reason}\n{putBack()}`, true)
	end

	local synced = waitForSync(instance, arguments.source :: string)
	if Deadline.Cancelled(Scope.Deadline()) then return revert("the call was cancelled") end
	if not synced then
		return revert(
			`wrote {file} but Studio's copy didn't change within {SYNC_TIMEOUT}s -- is the Rojo plugin connected?`
		)
	end

	restartedAt = os.clock()
	local failure = Swap.Start({}, arguments.players or 1)
	if failure then
		return revert(`the playtest wouldn't start: {failure}`)
	end

	local lines = { `applied to {file}; the playtest is running it, ready for the user to play` }
	if type(arguments.check) == "string" and arguments.check ~= "" then
		-- Only the test gets the previous version, so a check can require both in the same VM.
		local placed, refusal = Bridge.Invoke("run_luau", {
			context = "server",
			vm = "plugin",
			code = string.format(
				'gizmo.Make("ModuleScript", { Name = %q, Source = %q }, game:GetService("ServerStorage"))',
				PREVIOUS_PREFIX .. instance.Name,
				before
			),
		}, 30)
		if not placed or refusal.isError then
			local reason = if placed then refusal.content[1].text else tostring(refusal)
			return revert(`the playtest couldn't be given the previous version: {reason}`)
		end
		local reached, result = Bridge.Invoke("run_luau", {
			context = "server",
			vm = "game",
			code = arguments.check,
			timeoutSeconds = 60,
		}, 90)
		if not reached then
			return revert(`the check couldn't run: {tostring(result)}`)
		end
		local body = ""
		for _, item in result.content or {} do
			if type(item.text) == "string" then
				body ..= item.text
			end
		end
		if result.isError or not string.match(body, "^returned: true") then
			return revert(`the check didn't pass:\n{body}`)
		end
		table.insert(lines, "check passed")
	end

	local reached, logs = Bridge.Invoke("get_logs", { context = "server", severity = "error", sinceSeconds = math.ceil(os.clock() - (restartedAt :: number)) + 1 }, 10)
	if not reached then return revert(`the server's log couldn't be read: {tostring(logs)}`) end
	local errorText = ""
	for _, item in logs.content or {} do
		if type(item.text) == "string" then
			errorText ..= item.text
		end
	end
	if errorText ~= "" and not string.find(errorText, "^no log lines") then
		return revert(`the server logged errors after the restart:\n{errorText}`)
	end

	if Deadline.Cancelled(Scope.Deadline()) then return revert("the call was cancelled") end

	local gone = string.match(errorText, "^no log lines matched; (%d+) older lines")
	table.insert(lines, `no server errors {if gone then `in the lines still held; {gone} earlier ones are lost` else "since the restart"}`)
	keepApplied()
	return text(table.concat(lines, "\n"))
end

return Tool
