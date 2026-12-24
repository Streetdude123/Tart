--!strict

-- The variables of an unhandled error in a playtest Tart started, read while Studio's debugger holds it.
--
-- This owns ScriptDebuggerService.OnStopped. A DataModel that stops without one stays frozen, and the break mode is
-- everyone's, so the edit session turns it on last, once both sides of the test are listening:
-- https://create.roblox.com/docs/reference/engine/classes/ScriptDebuggerService

local Buffer = require(script.Parent.Parent.Log.Buffer)
local Locals = require(script.Parent.Locals)
local Path = require(script.Parent.Parent.Path)

-- One that fails every frame stops every frame, and the frame after a stop tells the game that no time has passed.
local MAX_ERRORS = 5
local MAX_STOPS = 10

-- The published types lack the debugger's.
local Enums: any = Enum

-- Kept with the plugin while the break mode is on. Studio saves the mode as if the person chose it, so one that dies in
-- the middle of a test would break on errors from then on.
local NOTE = "breakModeIsOurs"

type Stop = { Reason: any, ThreadIds: { number }?, ExceptionText: string? }

local Crashes = {}

local debugger: any = nil
local isListening, isOn = false, false
local note: (isOurs: boolean?) -> () = function() end
local seen: { [string]: boolean } = {}
local errors, stops = 0, 0

local function resume(): any
	return { steppedType = Enums.DebuggerResumeType.Resume }
end

local function codeOf(frame: Locals.Frame): string?
	-- This plugin's own variables, and other plugins', are nobody's business.
	if frame.ScriptPath == "" or string.find(frame.ScriptPath, "^PluginDebugService") then return nil end
	local instance: any = Path.Resolve(frame.ScriptPath)
	if not instance or not instance:IsA("LuaSourceContainer") then return nil end
	local isReadable, source = pcall(function(): string
		return instance.Source
	end)
	return if isReadable then string.split(source, "\n")[frame.Line] or "" else ""
end

local function read(stop: Stop)
	local message = stop.ExceptionText or ""
	if seen[message] then return end
	seen[message] = true
	errors += 1
	local stack = debugger:GetStackTrace((stop.ThreadIds :: { number })[1])
	local locals = Locals.Describe(message, stack.Frames, {
		Variables = function(frame: Locals.Frame): { Locals.Variable }
			return debugger:GetRootVariables(frame.Id)
		end,
		Children = function(reference: number): { Locals.Variable }
			return debugger:GetVariables(reference)
		end,
		Code = codeOf,
	})
	if locals then Buffer.Explain(message, locals) end
end

-- Stops holding errors, in every DataModel. OnStopped stays, for those already on their way.
local function quiet()
	pcall(function()
		debugger:SetExceptionBreakMode(Enums.DebugBreakModeType.Never)
	end)
end

-- Tart's own breakpoints never stop anything, so this one is the person's. With OnStopped set, only a step stops
-- again, one line on, and by then it's gone.
local function handBack(stop: Stop): ...any
	Crashes.Stop()
	local thread: number? = if stop.ThreadIds then stop.ThreadIds[1] else nil
	if not thread or stop.Reason == Enums.ScriptStoppedReason.Pause then
		task.defer(function()
			debugger:Pause()
		end)
		return resume()
	end
	-- In the table the docs show for this, Studio 0.751 takes no notice of a step.
	return Enums.DebuggerResumeType.StepOver, thread
end

local function onStopped(stop: Stop): ...any
	if stop.Reason ~= Enums.ScriptStoppedReason.Exception then return handBack(stop) end
	stops += 1
	pcall(read, stop)
	if errors >= MAX_ERRORS or stops >= MAX_STOPS then quiet() end
	return resume()
end

-- Makes this DataModel ready to be stopped, and says whether it is.
function Crashes.Listen(): boolean
	if isListening then return true end
	seen, errors, stops = {}, 0, 0
	isListening = pcall(function()
		debugger = game:GetService("ScriptDebuggerService" :: any)
		debugger.OnStopped = onStopped
	end)
	return isListening
end

-- For the edit session, once both sides of the test listen. Says whether it's on.
function Crashes.Watch(): boolean
	if not Crashes.Listen() then return false end
	note(true)
	isOn = pcall(function()
		debugger:SetExceptionBreakMode(Enums.DebugBreakModeType.Unhandled)
	end)
	-- Again, since another window that loaded in between has cleared it.
	note(if isOn then true else nil)
	return isOn
end

-- Leaves the debugger to the person, whose next test has nobody listening.
function Crashes.Stop()
	if not isListening then return end
	quiet()
	isListening = false
	debugger.OnStopped = nil
	if isOn then note(nil) end
	isOn = false
end

-- As the plugin loads, in every DataModel, since a client of a test with more players has a Studio of its own. The note may
-- also be another window's whose test is still running: that one keeps its mode, and what Studio saved is right again.
function Crashes.Recover(settings: { GetSetting: (any, string) -> any, SetSetting: (any, string, any) -> () })
	note = function(isOurs)
		settings:SetSetting(NOTE, isOurs)
	end
	if not settings:GetSetting(NOTE) then return end
	-- Cleared first: a window that turns its mode on after this leaves its own.
	note(nil)
	pcall(function()
		game:GetService("ScriptDebuggerService" :: any):SetExceptionBreakMode(Enums.DebugBreakModeType.Never)
	end)
end

return Crashes
