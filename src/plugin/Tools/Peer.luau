--!strict

-- Plumbing, not a tool anyone calls directly: it's tagged internal, so the server keeps it out of
-- the list it advertises but still routes tool/invoke to it.
--
-- "stop" is how a playtest ends: EndTest only works from inside the test server, which the edit
-- session isn't. "watch" and then "break" have the debugger read the variables of errors here, see
-- Playtest/Crashes. "conditions" is Playtest/Conditions in a client, and "put back" undoes what a Studio that died
-- left of either in the person's settings. "hold device" is for Capture/DeviceLoan, and "find lag" for ProfileScripts.
-- "others did" is asked before a window is closed, "settle" is Playtest/Ready, and "update" Playtest/Update.
-- "rojo" asks the door that Tart put into Rojo's plugin (src/rojo/Door.luau) how it is doing, or has it connect.

local Conditions = require(script.Parent.Parent.Playtest.Conditions)
local Crashes = require(script.Parent.Parent.Playtest.Crashes)
local DeviceLoan = require(script.Parent.Parent.Capture.DeviceLoan)
local Errors = require(script.Parent.Parent.Log.Errors)
local Breakpoints = require(script.Parent.Parent.Playtest.Breakpoints)
local Lag = require(script.Parent.Parent.Lib.Lag)
local Loans = require(script.Parent.Parent.Playtest.Loans)
local Ready = require(script.Parent.Parent.Playtest.Ready)
local Reply = require(script.Parent.Parent.Exec.Reply)
local Steps = require(script.Parent.Parent.Exec.Steps)
local Update = require(script.Parent.Parent.Playtest.Update)

type Result = Reply.Result

local Tool = {}

Tool.Definition = {
	name = "peer",
	description = "Internal. Ends the playtest it runs in, or watches it for errors.",
	inputSchema = {
		type = "object",
		properties = {
			action = { type = "string", enum = { "stop", "watch", "break", "conditions", "put back", "hold device", "find lag", "others did", "settle", "update", "rojo" } },
			context = { type = "string", enum = { "plugin", "server", "client" } },
			player = { type = "integer", minimum = 1 },
			lag = { type = "number" },
			device = { type = "string" },
			noted = { type = "object" },
			way = { type = "array" },
			seconds = { type = "number" },
			startsAt = { type = "number" },
			changes = { type = "array" },
			to = { type = "object" },
		},
		required = { "action" },
	},
	tags = { title = "Peer", internal = true },
}

function Tool.Run(arguments: { action: string?, lag: number?, device: string?, noted: { [string]: any }?, way: { any }?, seconds: number?, startsAt: number?, changes: { Update.Change }?, to: { [string]: any }? }): Result
	if arguments.action == "watch" then
		if not Crashes.Listen() then return Reply.Fail("this Studio's debugger can't be used") end
		return Reply.Text("watching")
	end
	if arguments.action == "break" then
		return if Crashes.Break() then Reply.Text("breaking") else Reply.Fail("nobody listens here")
	end
	if arguments.action == "put back" then
		return if Loans.PutBack(arguments.noted or {}) then Reply.Text("put back") else Reply.Fail("a test needs it")
	end
	if arguments.action == "conditions" then
		local problem = Conditions.Set(arguments)
		return if problem then Reply.Fail(problem) else Reply.Text("set")
	end
	if arguments.action == "hold device" then
		DeviceLoan.Hold(arguments.way)
		return Reply.Text("done")
	end
	if arguments.action == "find lag" then
		return { content = {}, structuredContent = Lag.Measure(arguments.seconds or 1, arguments.startsAt) }
	end
	if arguments.action == "others did" then
		return { content = {}, structuredContent = { what = Steps.OthersDid() or false } }
	end
	if arguments.action == "settle" then
		local waited, why = Ready.Settle(arguments.seconds or 0)
		return { content = {}, structuredContent = { waited = waited, why = why } }
	end
	if arguments.action == "update" then
		local updated, kept = Update.Make(arguments.changes or {})
		return { content = {}, structuredContent = { updated = updated, kept = kept } }
	end
	if arguments.action == "rojo" then
		local CoreGui, seconds = game:GetService("CoreGui"), arguments.seconds
		local door = (if seconds then CoreGui:WaitForChild("TartRojoDoor", seconds) else CoreGui:FindFirstChild("TartRojoDoor")) :: BindableFunction?
		return { content = {}, structuredContent = { rojo = if door then door:Invoke(arguments.to) else nil } }
	end
	if arguments.action and arguments.action ~= "stop" then
		return Reply.Fail(`this plugin knows no action "{arguments.action}"; it is older than the server`)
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
