-- Whether the fixture's error stops this DataModel, as it is or with the mode set to ARGS.mode first. Leaves the mode be
-- and something listening.
local debugger = game:GetService("ScriptDebuggerService")
local RunService = game:GetService("RunService")
local stops = 0
debugger.OnStopped = function()
	stops += 1
	return { steppedType = Enum.DebuggerResumeType.Resume }
end
if ARGS.mode then debugger:SetExceptionBreakMode(Enum.DebugBreakModeType[ARGS.mode]) end
RunService:SetAttribute("LiveCrash", nil)
task.wait(0.1)
RunService:SetAttribute("LiveCrash", "nil")
task.wait(0.4)
return stops
