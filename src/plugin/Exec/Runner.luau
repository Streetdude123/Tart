--!strict

-- Runs one chunk under a time limit, optionally once a condition holds.

local Deadline = require(script.Parent.Deadline)

local Runner = {}

export type Chunk = (...any) -> ...any

export type Options = {
	deadline: Deadline.Deadline,
	-- Polled every frame; the chunk runs once it returns something truthy.
	waitUntil: Chunk?,
}

-- Returns ok plus either the chunk's return value or what it raised. The rest goes to both chunks.
-- Once this has said the code did not run, it never will.
function Runner.Run(chunk: Chunk, options: Options, ...: any): (boolean, any)
	local deadline: Deadline.Deadline = options.deadline
	local limit: number = deadline.limit
	local predicate: Chunk? = options.waitUntil
	local started: boolean, abandoned: boolean, done: boolean = false, false, false
	local late: string = if predicate
		then `waitUntil timed out after {limit}s. Code did not run.`
		else `{limit}s passed before the code could start. Code did not run.`

	local function run(...: any): any
		if predicate then
			while not predicate(...) do
				task.wait()
			end
		end
		if abandoned or Deadline.Passed(deadline) then error(late, 0) end
		started = true
		return (chunk(...))
	end

	local ok: boolean, produced: any = false, nil
	local thread: thread = task.spawn(function(...: any): ()
		ok, produced = pcall(run, ...)
		done = true
	end, ...)

	-- A snippet that yields forever would otherwise wedge its caller. A tight loop with no yield
	-- still hangs everything, and nothing in Luau can preempt that.
	while not done and not Deadline.Passed(deadline) do
		task.wait()
	end
	if done then return ok, produced end

	abandoned = true
	local cancelled: boolean = pcall(task.cancel, thread)
	if not started then return false, late end
	if cancelled then return false, `the snippet was still running after {limit}s and was cancelled` end
	return false, `the snippet was still running after {limit}s and couldn't be cancelled, so it may still finish`
end

return Runner
