-- Lets this DataModel go on from any stop, until probes/crash_left.luau clears it.
game:GetService("ScriptDebuggerService").OnStopped = function()
	return { steppedType = Enum.DebuggerResumeType.Resume }
end
return true
