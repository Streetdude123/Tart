--!strict

local task = require("@lune/task")

local loadPlugin = require("./loadPlugin")

local Spec = {}

local function remote(className: string, fired: { number }, sends: () -> ()): any
	local function send()
		table.insert(fired, os.clock())
		sends()
	end
	return { IsA = function(_: any, class: string): boolean return class == className end, FireServer = send, InvokeServer = send }
end

Spec["remotes keep to their rate however long a step or an answer takes"] = function()
	local Load = loadPlugin("Lib/Load", { globals = { Random = { new = function(): any
		return {
			NextInteger = function(_: any, low: number): number return low end,
			NextNumber = function(_: any, low: number?): number return if low then 0.2 else 1 end,
		}
	end } } })
	local events: { number }, functions: { number } = {}, {}
	local input = { Hold = function() end, Release = function() end, Tap = function() end }
	local startedAt = os.clock()
	local done = Load.Wander(input, { seconds = 1, remotes = {
		{ remote = remote("RemoteEvent", events, function() end), perSecond = 20 },
		{ remote = remote("RemoteFunction", functions, function() coroutine.yield() end), perSecond = 5 },
	} })
	assert(os.clock() - startedAt < 1.6, "it waited for an answer that never came")
	assert(#events >= 15 and #events <= 21, `{#events} events in a second, not 20`)
	assert(#functions >= 4 and #functions <= 6, `{#functions} calls in a second, not 5`)
	assert(done.remoteCalls == #events + #functions and done.steps > 2)
	task.wait(0.3)
	assert(done.remoteCalls == #events + #functions, "it went on after it returned")
end

return Spec
