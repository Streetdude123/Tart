--!strict

-- Plumbing, not a tool anyone calls directly: it's tagged internal, so the server keeps it out of
-- the list it advertises but still routes tool/invoke to it.
--
-- "stop" is how a playtest ends: EndTest only works from inside the test server, which the edit
-- session isn't. "watch" and then "break" have the debugger read the variables of errors here, see
-- Playtest/Crashes, and "put back" undoes what that left in a Studio that died. "watch device" and "device is back" are
-- for Capture/DeviceLoan.

local Crashes = require(script.Parent.Parent.Playtest.Crashes)
local DeviceLoan = require(script.Parent.Parent.Capture.DeviceLoan)
local Errors = require(script.Parent.Parent.Log.Errors)
local Breakpoints = require(script.Parent.Parent.Playtest.Breakpoints)
local Reply = require(script.Parent.Parent.Exec.Reply)

type Result = Reply.Result

local Tool = {}

Tool.Definition = {
	name = "peer",
	description = "Internal. Ends the playtest it runs in, or watches it for errors.",
	inputSchema = {
		type = "object",
		properties = {
			action = { type = "string", enum = { "stop", "watch", "break", "put back", "watch device", "device is back" } },
			context = { type = "string", enum = { "plugin", "server", "client" } },
			player = { type = "integer", minimum = 1 },
		},
		required = { "action" },
	},
	tags = { title = "Peer", internal = true },
}

function Tool.Run(arguments: { action: string? }): Result
	if arguments.action == "watch" then
		if not Crashes.Listen() then return Reply.Fail("this Studio's debugger can't be used") end
		return Reply.Text("watching")
	end
	if arguments.action == "break" then
		return if Crashes.Break() then Reply.Text("breaking") else Reply.Fail("nobody listens here")
	end
	if arguments.action == "put back" then
		return if Crashes.PutBack() then Reply.Text("put back") else Reply.Fail("a test needs it")
	end
	if arguments.action == "watch device" then
		DeviceLoan.Watch()
		return Reply.Text("watching")
	end
	if arguments.action == "device is back" then
		DeviceLoan.Returned()
		return Reply.Text("done")
	end
	Crashes.Stop()
	Errors.Flush()
	Breakpoints.ClearAll()
	local ok, failure = pcall(function()
		(game:GetService("StudioTestService") :: any):EndTest("stopped by Tart")
	end)
	if not ok then
		return Reply.Fail(`couldn't end the test: {failure}`)
	end
	return Reply.Text("ended the playtest")
end

return Tool
