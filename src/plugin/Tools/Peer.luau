--!strict

-- Plumbing, not a tool anyone calls directly: it's tagged internal, so the server keeps it out of
-- the list it advertises but still routes tool/invoke to it.
--
-- "stop" is how a playtest ends: EndTest only works from inside the test server, which the edit
-- session isn't.

local Breakpoints = require(script.Parent.Parent.Playtest.Breakpoints)

type Result = {
	content: { { type: "text", text: string } },
	isError: boolean?,
}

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
	Breakpoints.ClearAll()
	local ok, failure = pcall(function()
		(game:GetService("StudioTestService") :: any):EndTest("stopped by Gizmo")
	end)
	if not ok then
		return { content = { { type = "text", text = `couldn't end the test: {failure}` } }, isError = true }
	end
	return { content = { { type = "text", text = "ended the playtest" } } }
end

return Tool
