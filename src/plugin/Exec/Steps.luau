--!strict

-- Gives each piece of an agent's code that edits the place its own named step in the person's undo history.
--
-- Measured in Studio 0.751: only one recording can be open in all of Studio, the person's drags and Rojo's included, so
-- none is ever held here, not even for a frame. An empty recording takes in every tracked change since the last step,
-- and leaves none when there was none, so a step is cut at once where the code begins and ends. Append doesn't join steps.
--
-- A step may hold what others changed while the code waited, so a failed run is taken back only when it never waited.

local RunService = game:GetService("RunService")
-- Only the edit session has a history, and this module is loaded into the game's own VM too, which may not even ask
-- whether it's the edit session.
local hasAnswer: boolean, isEdit: boolean = pcall(RunService.IsEdit, RunService)
local History: any = if hasAnswer and isEdit then game:GetService("ChangeHistoryService") else nil

local Scope = require(script.Parent.Scope)

local Steps = { CanRecord = History ~= nil }

export type Step = {
	-- Calls the chunk with the rest, and takes back what it did if it raises without ever having waited.
	Run: (chunk: (...any) -> ...any, ...any) -> any,
	-- The step also ends with the run it is part of.
	Finish: () -> (),
	-- What became of the changes, once a failed step has ended. Nil when it made none.
	note: string?,
}

-- "made" left a step in the history, "refused" is Studio busy with someone else's recording.
type Cut = "made" | "empty" | "refused"

type Open = {
	name: string,
	-- Its code uses the history itself, so nothing is recorded around it.
	isOwn: boolean,
	waited: boolean,
	ok: boolean,
	left: boolean,
	refused: boolean,
	-- Tells whether anything changed, when an empty recording would cost the person their redo.
	changed: (() -> boolean)?,
}

local TITLE_LENGTH = 40
local ROLLED_BACK = "Its changes were rolled back, except anything Destroy()ed and script Source."
local LEFT = "Its changes are still there: it waited, so others may have edited meanwhile. tart.Undo() takes back the last step, theirs included."
local NOT_UNDONE = "Its changes are still there; Studio didn't undo them."
local UNRECORDED = "Any changes it made are still there."

local count = 0
-- In the order they began.
local running: { Open } = {}
-- How many steps are open in each run. A timeline is one run with a step for each event.
local inScope: { [any]: number } = setmetatable({}, { __mode = "k" }) :: any
-- What tart.Undo took back last, whose redo isn't the person's to lose.
local undoneHere: string? = nil

local function top(): string?
	local can: boolean, name: string? = History:GetCanUndo()
	return if can then name else nil
end

local function cut(name: string): Cut
	local id: string? = History:TryBeginRecording(name)
	if not id then return "refused" end
	local ok: boolean, problem: any = pcall(History.FinishRecording, History, id, Enum.FinishRecordingOperation.Commit)
	if not ok then warn(`[Tart] couldn't end an undo step: {problem}`) end
	return if top() == name then "made" else "empty"
end

-- Whatever changed since the last step is this one's.
local function cutFor(open: Open): Cut
	local made: Cut = cut(open.name)
	if made == "made" then open.left = true end
	return made
end

local function title(code: string): string
	local line: string = string.match(code, "^[%s%-]*([^\r\n]*)") or ""
	if #line <= TITLE_LENGTH then return line end
	return (string.gsub(string.sub(line, 1, TITLE_LENGTH), "[\128-\255]+$", "")) .. "..."
end

local function newName(what: string): string
	repeat
		count += 1
	until not string.find(top() or "", `^Tart {count}:`)
	return `Tart {count}: {what}`
end

-- Even an empty recording clears what the person could redo.
local function wouldLoseRedo(): boolean
	local can: boolean, name: string? = History:GetCanRedo()
	return can and name ~= undoneHere
end

-- Costs a call for every property set, so it's only for while there is a redo to keep.
local function watch(): () -> boolean
	local changed = false
	local connections: { RBXScriptConnection } = {}
	local function heard(instance: Instance)
		if changed or instance:IsA("Camera") then return end
		for _, name in { "CoreGui", "PluginGuiService" } do
			if instance:IsDescendantOf(game:GetService(name :: any)) then return end
		end
		changed = true
	end
	for _, name in { "ItemChanged", "DescendantAdded", "DescendantRemoving" } do
		table.insert(connections, (game :: any)[name]:Connect(heard))
	end
	return function(): boolean
		for _, connection in connections do
			connection:Disconnect()
		end
		return changed
	end
end

local function isInside(scope: any): boolean
	local outer: any = scope and scope.parent
	while outer do
		if (inScope[outer] or 0) > 0 then return true end
		outer = outer.parent
	end
	return false
end

local function finishCut(open: Open)
	if open.isOwn then return end
	if open.changed then
		-- Behind the signals of its last changes.
		task.defer(function()
			if (open.changed :: any)() then cut(open.name) end
		end)
		return
	end
	open.refused = cutFor(open) == "refused"
end

-- Begins a step for `code`, or returns nil inside code that already has one.
function Steps.Begin(code: string): Step?
	local scope: any = Scope.Current()
	if isInside(scope) then return nil end

	local open: Open = {
		name = newName(title(code)),
		isOwn = string.find(code, "ChangeHistoryService", 1, true) ~= nil,
		waited = false,
		ok = false,
		left = false,
		refused = false,
	}
	-- Whatever changed before now is the run's that was last at work, or nobody's here.
	local latest: Open? = nil
	for _, other in running do
		-- It is only mid-way when it's waiting.
		other.waited = true
		if not other.isOwn then latest = other end
	end
	if not open.isOwn then
		if wouldLoseRedo() then
			open.changed = watch()
		elseif latest then
			cutFor(latest)
		else
			cut(`Changes before {open.name}`)
		end
	end
	table.insert(running, open)
	if scope then inScope[scope] = (inScope[scope] or 0) + 1 end

	local step: Step = { note = nil } :: any
	local isOver = false
	local function finish()
		if isOver then return end
		isOver = true
		table.remove(running, table.find(running, open))
		finishCut(open)
		if scope then
			inScope[scope] -= 1
			-- What the call left running goes in one more step, once the last of it has ended.
			scope.onIdle = if open.isOwn then nil else function()
				if not wouldLoseRedo() then cut(open.name) end
			end
		end
		if open.ok or step.note or open.isOwn then return end
		step.note = if open.left then LEFT elseif open.refused or open.changed then UNRECORDED else nil
	end
	local callOff = Scope.Cleanup(finish)
	function step.Finish()
		callOff()
		finish()
	end

	local function rollBack()
		if open.waited or open.isOwn or open.changed or cut(open.name) ~= "made" then return end
		local undone: boolean = pcall(History.Undo, History) and top() ~= open.name
		step.note = if undone then ROLLED_BACK else NOT_UNDONE
		-- Clears the redo, which would bring the failed half back.
		if undone then cut(open.name) end
	end

	function step.Run(chunk: (...any) -> ...any, ...: any): any
		-- Deferred work runs as soon as this thread waits, and not before.
		task.defer(function()
			open.waited = true
		end)
		local ok: boolean, produced: any = pcall(chunk, ...)
		open.ok = ok
		if ok then return produced end
		rollBack()
		error(produced, 0)
	end
	return step
end

export type Passing = { Made: () -> (), TakeBack: <T>(undo: () -> T) -> T }

-- For a tool's change that it puts back itself. A property set and set back would leave a step that does nothing, so its
-- steps are taken out of the history again, unless something else is on top by then.
function Steps.Passing(what: string): Passing
	if not History then
		return { Made = function() end, TakeBack = function(undo: () -> any): any return undo() end } :: any
	end
	local name: string = newName(what)
	cut(`Changes before {name}`)
	return {
		Made = function()
			cut(name)
		end,
		TakeBack = function(undo: () -> any): any
			cut(`Changes before the end of {name}`)
			local isOnTop: boolean = top() == name
			local result: any = undo()
			local back: string = `{name}, put back`
			if cut(back) == "made" and isOnTop and pcall(History.Undo, History) and pcall(History.Undo, History) then
				cut(back)
			end
			return result
		end,
	} :: any
end

-- What code sees as `tart.Undo`: takes back the last step in the history if it's an agent's, and returns its name.
function Steps.Undo(): string
	if not History then error("only the edit session has undo steps", 2) end
	local latest: Open? = running[#running]
	-- An edit of the code that asks is its own last step.
	if latest and not latest.isOwn and not latest.changed then cutFor(latest) end
	local name: string? = top()
	if not name or not string.find(name, "^Tart %d+:") then
		error(if name then `the last undo step is "{name}", which isn't an agent's` else "there is nothing to undo", 2)
	end
	local ok: boolean, problem: any = pcall(History.Undo, History)
	if not ok then error(problem, 2) end
	undoneHere = name
	return name
end

return Steps
