--!strict

-- Waits until everything printed so far is in Log/Buffer. MessageOut fires a moment after the printing
-- thread yields, never before, so reading the buffer straight away misses the last lines.

local Bridge = require(script.Parent.Parent.Bridge)

local Settle = {}

-- Yields for two server round trips or two frames, whichever ends first. Two, because Studio can handle a
-- reply or start a frame just before it fires the MessageOut events of that same pass, but not of the next.
-- Never errors. Work scheduled for a later frame, such as task.delay(0), isn't waited for.
function Settle.Wait(): ()
	local caller: thread = coroutine.running()

	-- Lets deferred work print first; the round trip alone can beat it.
	task.defer(caller)
	coroutine.yield()

	local settled: boolean = false
	local function finish(): ()
		if settled then return end
		settled = true
		if coroutine.status(caller) == "suspended" then task.spawn(caller) end
	end

	task.spawn(function(): ()
		task.wait()
		task.wait()
		finish()
	end)
	task.spawn(function(): ()
		for _ = 1, 2 do
			local ok: boolean, answered: boolean = pcall(Bridge.Ping)
			if not ok or not answered then return end
		end
		finish()
	end)
	if not settled then coroutine.yield() end
end

return Settle
