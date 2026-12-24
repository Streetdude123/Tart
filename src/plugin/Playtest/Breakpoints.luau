--!strict

-- The breakpoints of one job, apart from the person's. Studio keeps one per line and can't list them, but
-- removing one says whether it was there, so a line is cleared before it's used.

export type Breakpoints = {
	-- Sets what `wanted` describes and returns Studio's answer. Raises what Studio raises.
	Set: (instance: Instance, wanted: any) -> any,
	Remove: (instance: Instance, line: number) -> (),
	-- Removes every one, or those in one script.
	Clear: (instance: Instance?) -> (),
	-- What to tell the person about breakpoints of theirs that are gone.
	Notice: () -> string?,
}

local Breakpoints = {}

local everyone: { [Breakpoints]: boolean } = {}

-- Removes those of every job here. For just before a test ends: with one in a busy loop Studio took up to 7 s to stop,
-- and once crashed.
function Breakpoints.ClearAll()
	for points in table.clone(everyone) do
		points.Clear()
	end
end

function Breakpoints.new(): Breakpoints
	local debugger: any = game:GetService("ScriptDebuggerService" :: any)
	local ours: { [Instance]: { [number]: boolean } } = {}
	local replaced: { string } = {}
	local covered: { string } = {}

	local self = {} :: Breakpoints

	function self.Set(instance: Instance, wanted: any): any
		everyone[self] = true
		local lines = ours[instance] or {}
		ours[instance] = lines
		if not lines[wanted.Line] and debugger:RemoveBreakpoint(instance, wanted.Line) then
			table.insert(replaced, `{instance:GetFullName()}:{wanted.Line}`)
		end
		local result = debugger:AddBreakpoint(instance, wanted)
		local line: number = result.Line or wanted.Line
		if line ~= wanted.Line and not lines[line] then table.insert(covered, `{instance:GetFullName()}:{line}`) end
		-- Kept even when Studio couldn't verify it, since nothing says that leaves none behind.
		lines[line] = true
		return result
	end

	function self.Remove(instance: Instance, line: number)
		pcall(debugger.RemoveBreakpoint, debugger, instance, line)
		if ours[instance] then ours[instance][line] = nil end
	end

	function self.Clear(only: Instance?)
		for instance, lines in table.clone(ours) do
			if only and instance ~= only then continue end
			for line in table.clone(lines) do
				self.Remove(instance, line)
			end
			ours[instance] = nil
		end
		if next(ours) == nil then everyone[self] = nil end
	end

	function self.Notice(): string?
		local parts: { string } = {}
		if #replaced > 0 then table.insert(parts, `The user's breakpoint(s) at {table.concat(replaced, ", ")} are gone, since Studio keeps one per line; tell them.`) end
		if #covered > 0 then table.insert(parts, `So is any the user had at {table.concat(covered, ", ")}, where Studio moved a mark.`) end
		return if #parts > 0 then table.concat(parts, " ") else nil
	end

	return self
end

return Breakpoints
