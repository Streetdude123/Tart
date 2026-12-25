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

-- Ready over a character that is there after 1 s and gets its last part at 2 s. `marks` sets the game's own attribute at 4 s.
local function ready(options: any, marks: boolean?): (string, number, () -> number)
	local listening = 0
	local added: (() -> ())? = nil
	local isMarked = false
	local character = { DescendantAdded = { Connect = function(_: any, heard: () -> ()): any
		added = heard
		listening += 1
		return { Disconnect = function() listening -= 1 end }
	end } }
	local player: any = {
		HasAppearanceLoaded = function(): boolean return true end,
		GetAttribute = function(_: any, name: string): any return name == "TartServerReady" and isMarked or nil end,
	}
	task.delay(1, function() player.Character = character end)
	task.delay(2, function() if added then added() end end)
	if marks then task.delay(4, function() isMarked = true end) end
	local Load = loadPlugin("Lib/Load", { globals = { game = { GetService = function(): any
		return { GetPlayers = function(): any return { player } end }
	end } } })
	local how, took = Load.Ready(options)
	return how, took, function(): number return listening end
end

Spec["a character is ready once nothing was added to it for a while, or when the game says so"] = function()
	local how, took, listening = ready(nil)
	assert(how == "settled" and took > 3.4 and took < 3.8, `{how} after {took} s`)
	assert(listening() == 0, "it still listens")
	how, took = ready({ marker = true }, true)
	assert(how == "marker" and took >= 4 and took < 4.3, `{how} after {took} s`)
	for _, options in { { timeout = 0.5 }, { timeout = 2.5 }, { timeout = 2.5, marker = true } } do
		how, took = ready(options)
		assert(how == "timeout" and took >= options.timeout and took < options.timeout + 0.3, `{how} after {took} s, not {options.timeout}`)
	end
end

return Spec
