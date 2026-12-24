--!strict

-- Gives each piece of an agent's code that edits the place its own named step in the person's undo history.
--
-- A recording takes in whatever anyone changes while it's open, not only this plugin's changes, so a failed run is
-- taken back only when it never waited: then nothing else can have run in between. A run that waited keeps what it
-- did, as a step, and says so. A plugin gets one recording at a time, so runs that overlap take turns with it.

local RunService = game:GetService("RunService")
-- Only the edit session has a history, and a game's own code may not ask for the service at all.
local History: any = if RunService:IsEdit() then game:GetService("ChangeHistoryService") else nil

local Scope = require(script.Parent.Scope)

local Steps = {}

export type Step = {
	-- Calls the chunk with the rest, and takes back what it did if it raises without ever having waited.
	Run: (chunk: (...any) -> ...any, ...any) -> any,
	-- The step also ends with the run it is part of.
	Finish: () -> (),
	-- What became of the changes, once a failed step has ended. Nil when it made none.
	note: string?,
}

type Open = {
	name: string,
	-- Its code uses the one recording there is, so nothing is recorded around it.
	isOwn: boolean,
	waited: boolean,
	ok: boolean,
	-- Whether it has a step in the history.
	left: boolean,
	refused: boolean,
	-- A tool's own edits, which are only safe to undo together: a replacement and what put the original back.
	isWhole: boolean,
	-- The whole step its changes went into.
	joined: string?,
}

local TITLE_LENGTH = 40
local ROLLED_BACK = "Its changes were rolled back, except anything Destroy()ed and script Source."
local LEFT = "Its changes are still there: it waited, so others may have edited meanwhile. tart.Undo() takes back the last step, theirs included."
local NOT_UNDONE = "Its changes are still there; Studio didn't undo them."
-- What a call leaves running can edit for ever, and a person must get past it with Ctrl+Z.
local LATE_STEPS = 3
local UNRECORDED = "Any changes it made are still there, and Studio didn't record them for undo."

local count = 0
-- In the order they began.
local running: { Open } = {}
-- How many steps are open in each run. A timeline is one run with a step for each event.
local inScope: { [any]: number } = setmetatable({}, { __mode = "k" }) :: any
local recording: { id: string, step: Open }? = nil

local function top(): string?
	local can: boolean, name: string? = History:GetCanUndo()
	return if can then name else nil
end

local function title(code: string): string
	local line: string = string.match(code, "^[%s%-]*([^\r\n]*)") or ""
	if #line <= TITLE_LENGTH then return line end
	return (string.gsub(string.sub(line, 1, TITLE_LENGTH), "[\128-\255]+$", "")) .. "..."
end

-- An empty recording leaves no step, which is how a run that only read is told from one that edited.
local function close(): boolean
	local open = recording
	if not open then return false end
	recording = nil
	local step = open.step
	-- What it did before another run took its turn, with nothing on top since.
	local again: boolean = step.left and top() == step.name
	local operation = if again then Enum.FinishRecordingOperation.Append else Enum.FinishRecordingOperation.Commit
	local ok: boolean, problem: any = pcall(History.FinishRecording, History, open.id, operation)
	if not ok then warn(`[Tart] couldn't end an undo step: {problem}`) end
	if top() == step.name then step.left = true end
	return true
end

local function record(step: Open)
	for _, other in running do
		if other.isOwn then return end
	end
	local id: string? = History:TryBeginRecording(step.name)
	step.refused = id == nil
	if id then recording = { id = id, step = step } end
end

-- Whether a recording is open that another run may not cut in two.
local function isHeld(): boolean
	if not recording then return false end
	for _, step in running do
		if step.isWhole then return true end
	end
	return false
end

local function resume()
	local latest = running[#running]
	if latest and not recording then record(latest) end
end

-- What was changed with no recording open would otherwise become part of the next step, and be undone with it.
local function separate(name: string)
	local id: string? = History:TryBeginRecording(`Changes before {name}`)
	if id then pcall(History.FinishRecording, History, id, Enum.FinishRecordingOperation.Commit) end
end

local function isInside(scope: any): boolean
	local outer: any = scope and scope.parent
	while outer do
		if (inScope[outer] or 0) > 0 then return true end
		outer = outer.parent
	end
	return false
end

-- For threads a call left behind. Each stretch until the thread next waits is recorded by itself, as part of the
-- call's step while that is on top.
local function recordLate(open: Open): () -> ()
	local more = 0
	return function()
		if recording or open.isOwn then return end
		if more >= LATE_STEPS and top() ~= open.name then return end
		separate(open.name)
		local isNew: boolean = top() ~= open.name
		if isNew and more >= LATE_STEPS then return end
		record(open)
		-- Runs as soon as this thread waits or ends.
		task.defer(function()
			if not recording or recording.step ~= open then return end
			close()
			if isNew and top() == open.name then more += 1 end
			resume()
		end)
	end
end

local function begin(code: string, isWhole: boolean): Step?
	local scope: any = Scope.Current()
	if isInside(scope) then return nil end

	repeat
		count += 1
	until not string.find(top() or "", `^Tart {count}:`)
	local open: Open = {
		name = `Tart {count}: {title(code)}`,
		isOwn = string.find(code, "ChangeHistoryService", 1, true) ~= nil,
		waited = false,
		ok = false,
		left = false,
		refused = false,
		isWhole = isWhole,
	}
	-- Another run is only mid-way when it's waiting.
	for _, other in running do
		other.waited = true
	end
	local held: boolean = isHeld()
	if held then
		open.joined = (recording :: any).step.name
	elseif not close() and not open.isOwn and #running == 0 then
		separate(open.name)
	end
	table.insert(running, open)
	if scope then inScope[scope] = (inScope[scope] or 0) + 1 end
	if not held then record(open) end

	local step: Step = { note = nil } :: any
	local isOver = false
	local function finish()
		if isOver then return end
		isOver = true
		table.remove(running, table.find(running, open))
		if scope then
			inScope[scope] -= 1
			scope.onLate = recordLate(open)
		end
		if not isHeld() then
			close()
			resume()
		end
		if open.ok or step.note or open.isOwn then return end
		step.note = if open.left then LEFT
			elseif open.joined then `Any changes it made are still there, in the undo step "{open.joined}".`
			elseif open.refused then UNRECORDED
			else nil
	end
	local callOff = Scope.Cleanup(finish)
	function step.Finish()
		callOff()
		finish()
	end

	local function rollBack()
		if open.waited or not recording or recording.step ~= open then return end
		close()
		if not open.left then return end
		local undone: boolean = pcall(History.Undo, History) and top() ~= open.name
		step.note = if undone then ROLLED_BACK else NOT_UNDONE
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

-- Begins a step for `code`, or returns nil inside code that already has one.
function Steps.Begin(code: string): Step?
	return begin(code, false)
end

-- For a tool that edits the place itself: everything until the returned function is called, or the run ends, is one step.
function Steps.Whole(name: string): () -> ()
	local step: Step? = if History then begin(name, true) else nil
	return if step then step.Finish else function() end
end

-- What code sees as `tart.Undo`: takes back the last step in the history if it's an agent's, and returns its name.
function Steps.Undo(): string
	if not History then error("only the edit session has undo steps", 2) end
	if isHeld() then error(`"{(recording :: any).step.name}" is still going; undo once it's done`, 2) end
	close()
	local name: string? = top()
	if not name or not string.find(name, "^Tart %d+:") then
		resume()
		error(if name then `the last undo step is "{name}", which isn't an agent's` else "there is nothing to undo", 2)
	end
	local ok: boolean, problem: any = pcall(History.Undo, History)
	resume()
	if not ok then error(problem, 2) end
	return name :: string
end

return Steps
