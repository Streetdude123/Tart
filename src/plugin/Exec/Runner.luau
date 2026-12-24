--!strict

-- Runs one chunk under a time limit, optionally once a condition holds. No Roblox dependencies on
-- purpose: GameVm copies this module into the playtest, so both VMs time out the same way.

local Runner = {}

export type Chunk = (...any) -> ...any

export type Options = {
	-- Seconds, shared by the wait and the chunk. Nil never gives up.
	timeout: number?,
	-- Polled every frame; the chunk runs once it returns something truthy.
	waitUntil: Chunk?,
}

-- Returns ok plus either the chunk's return value or the failure text. The rest goes to both chunks.
function Runner.Run(chunk: Chunk, options: Options, ...: any): (boolean, any)
	local limit: number = options.timeout or math.huge
	local predicate: Chunk? = options.waitUntil
	local waiting: boolean = predicate ~= nil
	local startedAt: number = os.clock()
	local waitFailure: string = `waitUntil timed out after {limit}s. Code did not run.`

	local function run(...: any): any
		if predicate then
			while not predicate(...) do
				task.wait()
			end
			if os.clock() - startedAt >= limit then error(waitFailure, 0) end
			waiting = false
		end
		return (chunk(...))
	end

	local ok: boolean, produced: any = false, nil
	local done: boolean = false
	local thread: thread = task.spawn(function(...: any): ()
		ok, produced = pcall(run, ...)
		done = true
	end, ...)

	-- A snippet that yields forever would otherwise wedge its caller. A tight loop with no yield
	-- still hangs everything, and nothing in Luau can preempt that.
	while not done and os.clock() - startedAt < limit do
		task.wait()
	end
	if not done then
		pcall(task.cancel, thread)
		if waiting then return false, waitFailure end
		return false, `the snippet was still running after {limit}s and was cancelled`
	end
	return ok, produced
end

return Runner
