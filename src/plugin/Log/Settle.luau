--!strict

-- Runs code and reads what it printed, all of it, as soon as Studio has delivered it.
--
-- Studio delivers printed lines right after the round of deferred threads that printed them, and nothing tells a plugin
-- when that was if there were none. What a deferred thread defers runs a round later, and a message from the Tart
-- server never lands inside a round. So this waits out as many rounds as deferred events may nest, then asks the
-- server for a message, and once that is here the lines are too.
--
-- After a message Studio holds task.defer's threads until the next frame, so this takes one. Answering before it loses
-- lines: they came 2 to 4 ms after the print, often behind the server's answer.

local RunService = game:GetService("RunService")

local Bridge = require(script.Parent.Parent.Bridge)
local Buffer = require(script.Parent.Buffer)

local Settle = {}

-- Two, because the first may belong to the frame that is still going.
local FRAMES_WITHOUT_ANSWER = 2

-- Studio's own limit: https://create.roblox.com/docs/scripting/events/deferred
local MOST_NESTED = 10

local function delivered()
	local caller: thread = coroutine.running()
	for _ = 1, MOST_NESTED do
		task.defer(caller)
		coroutine.yield()
	end

	local frames, isOver = 0, false
	local connection: RBXScriptConnection
	local function over()
		if isOver then return end
		isOver = true
		connection:Disconnect()
		-- Its run may have been stopped meanwhile.
		if coroutine.status(caller) == "suspended" then task.spawn(caller) end
	end
	connection = RunService.Heartbeat:Connect(function()
		frames += 1
		if frames >= FRAMES_WITHOUT_ANSWER then over() end
	end)
	task.spawn(function()
		if Bridge.Request("echo", {}) then over() end
	end)
	coroutine.yield()
end

-- Returns what `run` returned, the lines logged since it started, and how many the buffer let go. Raises what it raised.
-- Work it leaves for a later frame, such as task.delay(0), isn't waited for.
function Settle.Run<T>(run: () -> T): (T, { Buffer.Entry }, number)
	local cursor: number = Buffer.written
	local ok: boolean, result: any = pcall(run)
	delivered()
	if not ok then error(result, 0) end
	return result, Buffer.Since(cursor)
end

return Settle
