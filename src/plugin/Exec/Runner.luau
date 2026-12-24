--!strict

-- Runs one chunk under a time limit, optionally once a condition holds.

local Deadline = require(script.Parent.Deadline)
local Scope = require(script.Parent.Scope)

local Runner = {}

export type Chunk = (...any) -> ...any

export type Options = {
	deadline: Deadline.Deadline,
	-- Polled every frame; the chunk runs once it returns something truthy.
	waitUntil: Chunk?,
	-- What to call the chunk when it has to be stopped. "the snippet" when left out.
	what: string?,
}

-- Returns ok plus either the chunk's return value or what it raised. The rest goes to both chunks.
-- Once this has said the code did not run, it never will. Threads the chunk leaves behind go on after it
-- returns, and are stopped with it when the time is over.
function Runner.Run(chunk: Chunk, options: Options, ...: any): (boolean, any)
	local deadline: Deadline.Deadline = options.deadline
	local predicate: Chunk? = options.waitUntil
	local started: boolean, abandoned: boolean = false, false

	-- Whether waitUntil has yet to return anything, nil included.
	local isMute: boolean = false
	local function told(...: any): any
		isMute = select("#", ...) == 0
		return (...)
	end

	local function late(): string
		local spent: string = Deadline.Spent(deadline)
		return if predicate
			then `waitUntil still wasn't true {spent}{if isMute then "; it never returned anything, so check that it says 'return'" else ""}. Code did not run.`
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
		return (chunk(...))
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
		Scope.Clean(scope)
		return ok, produced
	end

	abandoned = true
	local going: number = Scope.Stop(scope)
	Scope.Clean(scope)
	if not started then return false, late() end
	local what: string = `{options.what or "the snippet"} was still running {Deadline.Spent(deadline)}`
	if going == 0 then return false, `{what} and was stopped` end
	return false, `{what}. {going} thread(s) of it couldn't be stopped and are still running`
end

return Runner
