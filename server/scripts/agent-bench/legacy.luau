--!strict

-- Runs the modernised modules with a clock of their own, and prints what is wrong with what they did, or "fine".

local luau = require("@lune/luau")
local process = require("@lune/process")
local serde = require("@lune/serde")

local sources: { [string]: string } = serde.decode("json", process.args[1])

local clock = 100
local later: { { at: number, run: () -> () } } = {}
local calls: { [string]: number } = { wait = 0, spawn = 0, delay = 0 }

local function pass(seconds: number)
	local upTo = clock + seconds
	table.sort(later, function(a, b)
		return a.at < b.at
	end)
	while later[1] and later[1].at <= upTo do
		local job = table.remove(later, 1) :: any
		clock = job.at
		job.run()
	end
	clock = upTo
end

local function old(name: string)
	return function()
		error(`{name} is still called`, 0)
	end
end

local environment = {
	task = {
		wait = function(seconds: number?): number
			calls.wait += 1
			pass(seconds or 0)
			return seconds or 0
		end,
		spawn = function(job: (...any) -> (), ...: any)
			calls.spawn += 1
			job(...)
		end,
		defer = function(job: (...any) -> (), ...: any)
			calls.spawn += 1
			job(...)
		end,
		delay = function(seconds: number, job: () -> ())
			calls.delay += 1
			table.insert(later, { at = clock + seconds, run = job })
		end,
	},
	os = {
		clock = function(): number
			return clock
		end,
		time = function(): number
			return clock
		end,
	},
	wait = old("wait"),
	spawn = old("spawn"),
	delay = old("delay"),
	tick = old("tick"),
}

local function load(name: string): any
	return luau.load(sources[name], { debugName = name, environment = environment, injectGlobals = true })()
end

local ok, problem = pcall(function()
	local Countdown = load("Countdown")
	assert(Countdown.HINT == "wait for it", "Countdown's words changed")
	assert(table.concat(Countdown.run(3), " ") == "3 2 1 go", "Countdown no longer counts down")
	assert(calls.wait == 3, "Countdown no longer waits a second for each number")

	local queue = load("Queue").new()
	local ran = 0
	for _ = 1, 2 do
		queue:push(function()
			ran += 1
		end)
	end
	queue:start()
	assert(ran == 2 and calls.spawn == 2 and queue.waited == 1 and calls.wait == 5, "Queue no longer runs its jobs as before")

	local burnt: number?
	load("Fuse").light(2, function(seconds: number)
		burnt = seconds
	end)
	assert(burnt == nil and calls.delay == 1, "Fuse no longer waits")
	pass(2)
	assert(burnt == 2, "Fuse gives another time than before")
end)
print(if ok then "fine" else (string.gsub(tostring(problem), "^.-:%d+: ", "")))
