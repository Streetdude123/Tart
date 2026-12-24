--!strict

-- Plumbing, not a tool anyone calls directly: it's tagged internal, so the server keeps it out of
-- the list it advertises but still routes tool/invoke to it.
--
-- "stop" is how a playtest ends: EndTest only works from inside the test server, which the edit
-- session isn't. "watch" has the debugger read the variables of errors here, see Playtest/Crashes.

local Crashes = require(script.Parent.Parent.Playtest.Crashes)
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
			action = { type = "string", enum = { "stop", "watch" } },
			context = { type = "string", enum = { "plugin", "server", "client" } },
			player = { type = "integer", minimum = 1 },
			-- Every client of the test, once they all watch; only given to its server.
			players = { type = "integer", minimum = 1 },
		},
		required = { "action" },
	},
	tags = { title = "Peer", internal = true },
}

function Tool.Run(arguments: { action: string?, players: number? }): Result
	if arguments.action == "watch" then
		if not Crashes.Listen() then return Reply.Fail("this Studio's debugger can't be used") end
		if arguments.players then Crashes.Watch(arguments.players) end
		return Reply.Text("watching")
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
