--!strict

-- What ScriptDebuggerService does when a script stops, as its docs, the staff's posts in its announcement and
-- scripts/live/crash-questions.mjs say.
-- https://create.roblox.com/docs/reference/engine/classes/ScriptDebuggerService
-- https://devforum.roblox.com/t/beta-studio-debugger-luau-api/4691312
--
-- The break mode is everyone's and OnStopped is each DataModel's own. A stop without one holds the DataModel. One set
-- while it's held runs at once. Its answer is the only way on, and a step stops again. Variables can only be read
-- during a stop. Where the docs are silent this takes the harsher reading: a DataModel that isn't running yet is held too.

local task = require("@lune/task")

export type Variable = { Name: string, Value: string, Type: string, Scope: string?, Children: { Variable }? }
export type Frame = { ScriptPath: string, Line: number, Variables: { Variable } }

local Debugger = {}

-- What every DataModel of one Studio window shares. It starts with the mode `saved` holds, which every window writes.
function Debugger.Shared(saved: any?): any
	local own = saved or { mode = "Never" }
	return { mode = own.mode, saved = own }
end

-- `held` hears whether the DataModel stands still.
function Debugger.new(shared: any, held: ((isHeld: boolean) -> ())?): any
	local callback: any = nil
	local now: any = nil
	local references: { any } = {}
	local self: any = { isHeld = false, stops = 0 }

	local function listed(variables: { Variable }): { any }
		local list = {}
		for index, variable in variables do
			local reference = 0
			if variable.Type == "LazyTable" then
				table.insert(references, variable.Children or {})
				reference = #references
			end
			list[index] = { Name = variable.Name, Value = variable.Value, Type = variable.Type, Scope = variable.Scope or "Local", VariablesReference = reference }
		end
		return list
	end

	local function hold(isHeld: boolean)
		if self.isHeld == isHeld then return end
		self.isHeld = isHeld
		if held then held(isHeld) end
	end

	local function answer()
		local steps = 0
		while now and callback do
			steps += 1
			assert(steps < 100, "stepped for ever")
			hold(false)
			local ok, kind, thread = pcall(callback, now.info)
			-- As measured in 0.751: a step in the table the docs show is ignored.
			if not ok or type(kind) ~= "string" then kind = "Resume" end
			if kind == "Resume" then
				local after = now.after
				now = nil
				after()
				return
			end
			assert(thread == now.info.ThreadIds[1], "a step needs its thread")
			now.info = { Reason = "Step", ThreadIds = now.info.ThreadIds }
		end
		if now then hold(true) end
	end

	local function stop(reason: string, text: string?, frames: { Frame }, after: () -> ())
		self.stops += 1
		now = { info = { Reason = reason, ExceptionText = text, ThreadIds = if reason == "Pause" then {} else { 7 } }, frames = frames, after = after }
		answer()
	end

	-- A script raises. `after` is Studio logging it, which waits for the stop to end.
	function self.throw(text: string, frames: { Frame }, isHandled: boolean, after: () -> ())
		if shared.mode == "Always" or shared.mode == "Unhandled" and not isHandled then
			stop("Exception", text, frames, after)
		elseif not isHandled then
			after()
		end
	end

	-- A breakpoint of the person's is hit.
	function self.hit(frames: { Frame }, after: () -> ())
		stop("Breakpoint", nil, frames, after)
	end

	-- What the person's own button does.
	function self.resume()
		if not now then return end
		local after = now.after
		now = nil
		hold(false)
		after()
	end

	function self.reason(): string?
		return if now then now.info.Reason else nil
	end

	self.service = setmetatable({
		SetExceptionBreakMode = function(_: any, mode: string)
			shared.mode, shared.saved.mode = mode, mode
		end,
		GetStackTrace = function(_: any, thread: number): any
			assert(now and thread == 7, "threadId is invalid")
			local frames = {}
			for index, frame in now.frames do
				frames[index] = { Id = index, Name = "", ScriptPath = frame.ScriptPath, Line = frame.Line }
			end
			return { Frames = frames }
		end,
		GetRootVariables = function(_: any, id: number): { any }
			return if now then listed(now.frames[id].Variables) else {}
		end,
		GetVariables = function(_: any, reference: number): { any }
			return if now then listed(references[reference]) else {}
		end,
		Pause = function()
			task.defer(function()
				if not now then stop("Pause", nil, {}, function() end) end
			end)
		end,
	}, {
		__index = function(_: any, key: string)
			error(`{key} can't be read`)
		end,
		__newindex = function(_: any, key: string, value: any)
			assert(key == "OnStopped", key)
			local isFirst = callback == nil
			callback = value
			if now and self.isHeld and isFirst and value then answer() end
		end,
	} :: any)
	return self
end

return Debugger
