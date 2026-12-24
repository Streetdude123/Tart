--!strict

-- Time that moves only when a spec says so, so a slow machine can't put its steps in another order.

local task = require("@lune/task")

export type Clock = { delay: (seconds: number, fn: (...any) -> ...any, ...any) -> (), wait: (seconds: number?) -> () }

local Clock = {}

type Timer = { at: number, order: number, run: () -> () }

-- `wait` moves the time, running what falls due on the way, earliest first.
function Clock.New(): Clock
	local now, made = 0, 0
	local timers: { Timer } = {}
	return {
		delay = function(seconds: number, fn: (...any) -> ...any, ...: any)
			local given = table.pack(...)
			made += 1
			table.insert(timers, { at = now + seconds, order = made, run = function()
				fn(table.unpack(given, 1, given.n))
			end })
		end,
		wait = function(seconds: number?)
			local endsAt: number = now + (seconds or 0)
			while true do
				table.sort(timers, function(a, b)
					return if a.at ~= b.at then a.at < b.at else a.order < b.order
				end)
				if not timers[1] or timers[1].at > endsAt then break end
				local timer = table.remove(timers, 1) :: Timer
				now = math.max(now, timer.at)
				task.spawn(timer.run)
			end
			now = endsAt
		end,
	}
end

return Clock
