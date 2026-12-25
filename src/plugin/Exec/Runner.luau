--!strict

-- Runs one chunk under a time limit, optionally once a condition holds.

local Deadline = require(script.Parent.Deadline)
local Scope = require(script.Parent.Scope)
local Serialize = require(script.Parent.Serialize)

local Runner = {
	-- Begins an undo step for some code. Env sets it in the edit session, the only place with an undo history.
	Record = nil :: ((code: string) -> Step?)?,
	-- Told as a chunk starts, after anything it waited for. Says whether it's the call's first. Env sets both.
	Begin = nil :: (() -> boolean)?,
	-- Waits for the pictures the call's code asked for, while what the code made is still there to be in them.
	Rest = nil :: ((deadline: Deadline.Deadline, hasFailed: boolean) -> ())?,
}

type Step = { Run: (chunk: Chunk, ...any) -> any, Finish: () -> (), note: string? }

export type Chunk = (...any) -> ...any

export type Options = {
	deadline: Deadline.Deadline,
	-- Polled every frame; the chunk runs once it returns something truthy.
	waitUntil: Chunk?,
	-- What to call the chunk when it has to be stopped. "the snippet" when left out.
	what: string?,
	-- The chunk's source, when it's an agent's code, which gets an undo step.
	code: string?,
}

-- Returns ok plus either the chunk's return value or what it raised, then what became of the changes of a chunk
-- that failed. The rest goes to both chunks.
-- Once this has said the code did not run, it never will. Threads the chunk leaves behind go on after it
-- returns, and are stopped with it when the time is over.
function Runner.Run(chunk: Chunk, options: Options, ...: any): (boolean, any, string?)
	local deadline: Deadline.Deadline = options.deadline
	local predicate: Chunk? = options.waitUntil
	local started: boolean, abandoned: boolean = false, false
	local isFirst: boolean = false
	local step: Step? = nil

	-- What waitUntil returned last. It may give a reason after the false.
	local last: { [any]: any }? = nil
	local function told(...: any): any
		last = table.pack(...)
		return (...)
	end

	local function answer(): string
		if not last then return "" end
		if last.n == 0 then return "; it never returned anything, so check that it says 'return'" end
		local shown: { string } = {}
		for index = 1, last.n do
			local ok: boolean, text: any = pcall(Serialize.Render, last[index])
			shown[index] = if ok then text else "?"
		end
		return `; it last returned {table.concat(shown, ", ")}`
	end

	local function late(): string
		local spent: string = Deadline.Spent(deadline)
		return if predicate
			then `waitUntil still wasn't true {spent}{answer()}. Code did not run.`
			else `the time was over {spent}, before the code could start. Code did not run.`
	end

	local function run(...: any): any
		if predicate then
			while not told(predicate(...)) do
				task.wait()
			end
		end
		if abandoned or Deadline.Passed(deadline) then error(late(), 0) end
		started = true
		isFirst = Runner.Begin ~= nil and Runner.Begin()
		step = if options.code and Runner.Record then Runner.Record(options.code) else nil
		return if step then step.Run(chunk, ...) else (chunk(...))
	end

	local ok: boolean, produced: any = false, nil
	local finished = Deadline.Gate()
	local scope: Scope.Scope = Scope.Inner(deadline)
	Scope.Spawn(scope, function(...: any): ()
		ok, produced = pcall(run, ...)
		finished.Open()
	end, ...)

	-- A tight loop with no yield still hangs everything, and nothing in Luau can preempt that.
	if finished.Wait(deadline) then
		if isFirst and Runner.Rest then Runner.Rest(deadline, not ok) end
		Scope.Clean(scope)
		return ok, produced, if step then step.note else nil
	end

	abandoned = true
	local going: number = Scope.Stop(scope)
	Scope.Clean(scope)
	if not started then return false, late() end
	local what: string = `{options.what or "the snippet"} was still running {Deadline.Spent(deadline)}`
	local note: string? = if step then step.note else nil
	if going == 0 then return false, `{what} and was stopped`, note end
	return false, `{what}. {going} thread(s) of it couldn't be stopped and are still running`, note
end

return Runner
