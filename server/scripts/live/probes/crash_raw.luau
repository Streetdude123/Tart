-- What Studio itself hands an OnStopped, which takes the place of the plugin's here: run it last in a test.
-- ARGS.kind is how the fixture fails, ARGS.line sets a breakpoint there first, ARGS.logpoint makes it one that never
-- pauses, ARGS.step answers the first stop with a step, as "table" or "pair", or asks for a "pause" and resumes.
local debugger = game:GetService("ScriptDebuggerService")
local LogService = game:GetService("LogService")
local RunService = game:GetService("RunService")

local crash = if RunService:IsServer() then game:GetService("ServerScriptService").Fixture.Crash else game:GetService("ReplicatedFirst").Crash
local events = {}
local startedAt = os.clock()
local function add(event) event.ms = (os.clock() - startedAt) * 1000; table.insert(events, event) end

RunService:SetAttribute("LiveCrash", nil)
task.wait(0.1)
local listener = LogService.MessageOut:Connect(function(text) add({ logged = text }) end)
debugger.OnStopped = function(stop)
	local began = os.clock()
	local event = { reason = stop.Reason.Name, text = stop.ExceptionText, threads = #(stop.ThreadIds or {}) }
	local ok, problem = pcall(function()
		event.frames = {}
		for index, frame in debugger:GetStackTrace(stop.ThreadIds[1]).Frames do
			if index > 3 then break end
			local variables = {}
			for _, one in debugger:GetRootVariables(frame.Id) do
				if one.Scope == Enum.ScriptVariableScope.Global then continue end
				table.insert(variables, `{one.Scope.Name} {one.Name}: {one.Type} = {one.Value} ({one.VariablesReference})`)
			end
			table.insert(event.frames, { path = frame.ScriptPath, line = frame.Line, variables = variables })
		end
	end)
	event.problem = if ok then nil else tostring(problem)
	event.readMs = (os.clock() - began) * 1000
	local first = #events == 0 or not events[1].reason
	add(event)
	-- Whether the mode can be changed from in here is a question of its own.
	event.canTurnOff = pcall(debugger.SetExceptionBreakMode, debugger, Enum.DebugBreakModeType.Never)
	if ARGS.step == "pause" and first then
		debugger:Pause()
	elseif ARGS.step and first then
		if ARGS.step == "pair" then return Enum.DebuggerResumeType.StepOver, stop.ThreadIds[1] end
		return { steppedType = Enum.DebuggerResumeType.StepOver, threadId = stop.ThreadIds[1] }
	end
	return { steppedType = Enum.DebuggerResumeType.Resume }
end

local placed
local ok, problem = pcall(function()
	debugger:SetExceptionBreakMode(if ARGS.line then Enum.DebugBreakModeType.Never else Enum.DebugBreakModeType.Unhandled)
	if ARGS.line then
		placed = debugger:AddBreakpoint(crash, { Line = ARGS.line, LogMessage = if ARGS.logpoint then "'live logpoint'" else nil, ContinueExecution = ARGS.logpoint == true })
	end
	RunService:SetAttribute("LiveCrash", ARGS.kind)
	task.wait(0.7)
end)
-- Off before nobody listens, or the next error would hold Studio.
debugger:SetExceptionBreakMode(Enum.DebugBreakModeType.Never)
if placed then debugger:RemoveBreakpoint(crash, placed.Line) end
listener:Disconnect()
task.wait(0.1)
debugger.OnStopped = nil
return { events = events, problem = if ok then nil else tostring(problem) }
