--!strict

local task = require("@lune/task")

local loadPlugin = require("./loadPlugin")

local Deadline = loadPlugin("Exec/Deadline")
local Scope = loadPlugin("Exec/Scope")

local Spec: { [string]: () -> () } = {}

local function expectError(problem: any, expected: string)
	assert(type(problem) == "string" and string.find(problem, expected, 1, true), `expected {expected} in: {problem}`)
end

Spec["cleanups run last first, one that errors doesn't stop the rest, and one called off never runs"] = function()
	local scope = Scope.Root(Deadline.In(nil), 0)
	Scope.Adopt(scope)
	local order: { string } = {}
	local function add(name: string): () -> ()
		return Scope.OnEnd(function()
			table.insert(order, name)
		end)
	end
	add("first")
	Scope.OnEnd({ Destroy = function()
		table.insert(order, "destroyed")
	end })
	Scope.OnEnd(function()
		error("broken cleanup, on purpose", 0)
	end)
	add("off")()
	add("last")
	local startedAt = os.clock()
	Scope.Clean(scope)
	assert(os.clock() - startedAt < 1, "it waited for the one that errored")
	assert(table.concat(order, " ") == "last destroyed first", table.concat(order, " "))
	local ok, problem = pcall(Scope.OnEnd, print)
	assert(not ok)
	expectError(problem, "this run has ended")
end

Spec["a cancel reaches every part of a call, once, and never its caller"] = function()
	local call = Deadline.In(nil)
	local part = Deadline.Within(call, 60)
	local inner = Deadline.Within(part, 60)
	local heard = { 0, 0 }
	Deadline.OnPassed(inner, function()
		heard[1] += 1
	end)
	Deadline.OnPassed(inner, function()
		heard[2] += 1
	end)()
	Deadline.Cancel(part)
	Deadline.Cancel(call)
	assert(heard[1] == 1 and heard[2] == 0)
	Deadline.OnPassed(Deadline.In(0.05), function()
		heard[2] += 1
	end)()
	task.wait(0.1)
	assert(heard[2] == 0, "it was called off, and its time came all the same")
	assert(Deadline.Cancelled(inner) and Deadline.Passed(inner))

	local alone = Deadline.In(nil)
	Deadline.Cancel(Deadline.Within(alone, 1))
	assert(not Deadline.Passed(alone))
end

Spec["a part never outlasts its call, and what crosses is the time really left"] = function()
	local sent = Deadline.Send(Deadline.Within(Deadline.In(1), 60))
	assert(sent.limit == 1 and sent.left <= 1)
	local before = os.clock()
	Scope.Adopt(Scope.Root(Deadline.In(0.05), 0))
	local ok, problem = pcall(Scope.Wait, 5)
	assert(not ok and os.clock() - before < 1)
	expectError(problem, "stopped after 0.05s")
end

Spec["long work that never waits lets frames through and hears a cancel"] = function()
	local deadline = Deadline.In(nil)
	Scope.Adopt(Scope.Root(deadline, 0))
	task.delay(0.1, Deadline.Cancel, deadline)
	local startedAt = os.clock()
	local ok, problem = pcall(function()
		while os.clock() - startedAt < 3 do
			Scope.Breathe()
		end
	end)
	assert(not ok, "it never heard")
	expectError(problem, "stopped when the call was cancelled")
end

Spec["a gate lets its waiter go at once, or at the deadline, and copes with one that was cancelled"] = function()
	local gate = Deadline.Gate()
	local passed: any = nil
	local waiter = task.spawn(function()
		passed = gate.Wait(Deadline.In(nil))
	end)
	gate.Open()
	assert(passed == true and coroutine.status(waiter) == "dead" and gate.Wait(Deadline.In(0)) == true)

	local shut = Deadline.Gate()
	assert(shut.Wait(Deadline.In(0.05)) == false)
	task.cancel(task.spawn(function()
		shut.Wait(Deadline.In(nil))
	end))
	shut.Open()
end

Spec["stopping a run stops the runs inside it, and cleaning it cleans them"] = function()
	local outer = Scope.Root(Deadline.In(nil), 0)
	local ticks, cleaned = 0, false
	Scope.Spawn(outer, function()
		Scope.Spawn(Scope.Inner(Deadline.In(nil)), function()
			Scope.OnEnd(function()
				cleaned = true
			end)
			while true do
				ticks += 1
				task.wait()
			end
		end)
	end)
	assert(Scope.Stop(outer) == 0 and not cleaned)
	Scope.Clean(outer)
	local before = ticks
	task.wait(0.05)
	assert(ticks == before and cleaned)
end

Spec["a thread the code makes with coroutine.create stops with its run"] = function()
	local scope = Scope.Root(Deadline.In(nil), 0)
	local ticks = 0
	Scope.Spawn(scope, function()
		local made = Scope.Coroutine.create(function(step: number)
			while true do
				ticks += step
				task.wait()
			end
		end)
		coroutine.resume(made, 2)
	end)
	assert(ticks == 2 and Scope.Stop(scope) == 0)
	task.wait(0.05)
	assert(ticks == 2, "it runs on after its call")
end

Spec["a stopped run can't start more threads"] = function()
	local scope = Scope.Root(Deadline.In(nil), 0)
	local started = false
	Scope.Spawn(scope, function()
		while true do
			pcall(function()
				Scope.Stop(scope)
				Scope.Task.spawn(function()
					started = true
				end)
			end)
			task.wait()
		end
	end)
	assert(Scope.Stop(scope) == 0 and not started)
end

return Spec
