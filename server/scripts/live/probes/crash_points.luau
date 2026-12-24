-- Removes every breakpoint from the edit place and has nothing stop on errors.
local debugger = game:GetService("ScriptDebuggerService")
debugger:ClearBreakpoints()
debugger:SetExceptionBreakMode(Enum.DebugBreakModeType.Never)
return true
