-- In edit, with no test running: whether errors still stop, and as a control whether they do once asked to.
local debugger = game:GetService("ScriptDebuggerService")
local stops = 0
debugger.OnStopped = function()
	stops += 1
	return { steppedType = Enum.DebuggerResumeType.Resume }
end
local function count()
	stops = 0
	task.spawn(function() error("[live] crash_left, on purpose") end)
	task.wait(0.2)
	return stops
end
local left = count()
debugger:SetExceptionBreakMode(Enum.DebugBreakModeType.Unhandled)
local control = count()
debugger:SetExceptionBreakMode(Enum.DebugBreakModeType.Never)
task.wait(0.1)
debugger.OnStopped = nil
return { left = left, control = control }
