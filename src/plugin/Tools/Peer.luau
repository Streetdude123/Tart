--!strict

-- Plumbing, not a tool anyone calls directly: it's tagged internal, so the server keeps it out of
-- the list it advertises but still routes tool/invoke to it.
--
-- "stop" is how a playtest ends: EndTest only works from inside the test server, which the edit
-- session isn't.

local Errors = require(script.Parent.Parent.Log.Errors)
local Breakpoints = require(script.Parent.Parent.Playtest.Breakpoints)
local Reply = require(script.Parent.Parent.Exec.Reply)

type Result = Reply.Result

local Tool = {}

Tool.Definition = {
	name = "peer",
	description = "Internal. Ends the playtest it runs in.",
	inputSchema = {
		type = "object",
		properties = {
			action = { type = "string", enum = { "stop" } },
			context = { type = "string", enum = { "plugin", "server", "client" } },
		},
		required = { "action" },
	},
	tags = { title = "Peer", internal = true },
}

function Tool.Run(): Result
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
