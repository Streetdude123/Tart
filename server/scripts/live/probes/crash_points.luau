-- Sets a plain breakpoint in the edit place, or removes all of them and has nothing stop on errors.
local debugger = game:GetService("ScriptDebuggerService")
if ARGS.set then return debugger:AddBreakpoint(game:GetService("ServerScriptService").Fixture.Crash, { Line = ARGS.set }).Verified end
debugger:ClearBreakpoints()
debugger:SetExceptionBreakMode(Enum.DebugBreakModeType.Never)
return true
