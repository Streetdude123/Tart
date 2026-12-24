-- Has a breakpoint of the person's hold this DataModel: through the plugin's own handling, or with ARGS.yield by an
-- OnStopped that never answers. Nothing here can let it go again; only the end of the test does.
local debugger = game:GetService("ScriptDebuggerService")
local crash = if game:GetService("RunService"):IsServer() then game:GetService("ServerScriptService").Fixture.Crash else game:GetService("ReplicatedFirst").Crash
if ARGS.yield then
	debugger:SetExceptionBreakMode(Enum.DebugBreakModeType.Never)
	debugger.OnStopped = function() coroutine.yield() end
end
local placed = debugger:AddBreakpoint(crash, { Line = ARGS.line })
-- Late enough for this answer to be on its way.
task.delay(0.5, function() game:GetService("RunService"):SetAttribute("LiveCrash", "nil") end)
return placed.Verified
