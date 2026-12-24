--!strict

-- Runs code and reads what it printed, all of it, in one frame.
--
-- Studio delivers printed lines once a frame, in the step where messages and HTTP answers arrive, so of code that
-- runs in that step nobody can tell which lines made the delivery. Whatever is printed later in a frame makes the
-- next one. So code starts at the first signal after arrivals, its end is noticed at one, and the log is read at
-- the first signal of the frame after.

local RunService = game:GetService("RunService")

local Buffer = require(script.Parent.Buffer)
local Scope = require(script.Parent.Parent.Exec.Scope)

local Settle = {}

type Signal = "PreAnimation" | "Heartbeat"

-- PreAnimation comes first after arrivals, but never in edit and perhaps not in a paused playtest.
local function nextSignal(): Signal
	local caller: thread = coroutine.running()
	local connections: { RBXScriptConnection } = {}
	for _, name: Signal in { "PreAnimation", "Heartbeat" } :: { Signal } do
		table.insert(connections, (RunService :: any)[name]:Connect(function()
			for _, connection in connections do
				connection:Disconnect()
			end
			task.spawn(caller, name)
		end))
	end
	return coroutine.yield()
end

-- Returns what `run` returned, the lines logged since it started, and how many earlier ones the buffer let go. Raises what it raised. Work it leaves for
-- a later frame, such as task.delay(0), isn't waited for.
function Settle.Run<T>(run: () -> T): (T, { Buffer.Entry }, number)
	local seen: Signal = nextSignal()
	local cursor: number = Buffer.written
	local done: boolean, ok: boolean, result: any = false, false, nil
	Scope.Task.spawn(function()
		ok, result = pcall(run)
		done = true
	end)
	-- Code that waited may have ended in the arrivals step, so its end only counts from the next signal.
	while not done do
		seen = nextSignal()
	end
	-- The Heartbeat of the same frame is too early.
	if nextSignal() == "Heartbeat" and seen == "PreAnimation" then nextSignal() end
	if not ok then error(result, 0) end
	return result, Buffer.Since(cursor)
end

return Settle
