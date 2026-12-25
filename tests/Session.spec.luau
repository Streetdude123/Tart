--!strict

local task = require("@lune/task")

local loadPlugin = require("./loadPlugin")

local Spec = {}

Spec["a playtest Studio won't start is an error at once, and the server hears it ended"] = function()
	local ended: any = nil
	local test: string? = nil
	local Session = loadPlugin("Playtest/Session", {
		modules = { Breakpoints = { ClearAll = function() end }, Bridge = {
			Connection = function(): any
				return { sessionId = "edit" }
			end,
			SetTest = function(id: string?)
				test = id
			end,
			Test = function(what: string, details: any): any
				if what == "ended" then ended = details end
				return { id = "t1" }
			end,
		}, Conditions = { Before = function() end }, Crashes = { Stop = function() end }, Loans = { ReturnAll = function() end } },
		globals = { game = { GetService = function(): any
			return { ExecutePlayModeAsync = function()
				error("already playing")
			end }
		end } },
	})
	local overs = 0
	local launched = Session.Launch({ players = 1, over = function()
		overs += 1
	end })
	local failure = launched.problem
	assert(not launched.open and failure and string.find(failure, "Studio couldn't start the playtest: .*already playing"), failure)
	task.wait()
	assert(overs == 1 and test == nil and ended.id == "t1" and ended.reason == failure)
end

Spec["a playtest whose call was over before it could start is given back, and Studio never hears of it"] = function()
	local ended: any = nil
	local Scope = loadPlugin("Exec/Scope")
	local Deadline = loadPlugin("Exec/Deadline")
	local Session = loadPlugin("Playtest/Session", {
		modules = { Breakpoints = {}, Bridge = { Test = function(what: string, details: any): any
			if what == "ended" then ended = details end
			return { id = "t1" }
		end }, Conditions = {}, Crashes = {}, Loans = { ReturnAll = function() end } },
	})
	local deadline = Deadline.In(nil)
	Deadline.Cancel(deadline)
	local launched: any = nil
	task.spawn(function()
		Scope.Adopt(Scope.Root(deadline, 0))
		launched = Session.Launch({ players = 2 })
	end)
	assert(not launched.open and ended.id == "t1" and ended.reason == launched.problem)
end

-- A window whose playtest comes up, and what its server was asked. `answers` replaces what it says to a question.
local function window(answers: { [string]: any }): (any, { string })
	local asked: { string } = {}
	local Session = loadPlugin("Playtest/Session", {
		modules = {
			Breakpoints = { ClearAll = function() end },
			Conditions = { Before = function() end, After = function()
				table.insert(asked, "conditions")
			end },
			Crashes = { Stop = function() end, Watch = function(): boolean return true end },
			Loans = { ReturnAll = function() end },
			Bridge = { SetTest = function() end, Test = function(action: string, params: any): any
				table.insert(asked, if action == "await" then `await {params.clients}` else action)
				return answers[action] or { id = "t", connected = true, player = 2, running = "a test" }
			end },
		},
		globals = { game = { GetService = function(): any
			local function play() task.wait(60) end
			return { ExecutePlayModeAsync = play, ExecuteMultiplayerTestAsync = play }
		end } },
	})
	return Session, asked
end

Spec["a launch waits for every client, sets the conditions and then waits until the game can be played, unless told not to"] = function()
	for ready, expected in { [true] = "refresh, start, await 3, conditions, ready", [false] = "refresh, start, await 3, conditions" } do
		local Session, asked = window({})
		local launched = Session.Launch({ players = 3, ready = ready })
		assert(launched.open and launched.player == 2 and not launched.problem)
		assert(table.concat(asked, ", ") == expected, table.concat(asked, ", "))
		Session.Await(1)
		assert(asked[#asked] == "await 1", "being connected is all anyone else waits for")
	end
end

Spec["a launch says as data whether the test is still open and why its errors come without variables"] = function()
	local Session = window({ breakMode = { mode = "other" }, ready = { problem = "the server isn't ready" } })
	local launched = Session.Launch({ players = 1, variables = true })
	assert(launched.open and launched.problem == "the playtest started, but the server isn't ready", launched.problem)
	assert(launched.noVariables == "Studio is set to break on errors")
end

Spec["a launch whose call was cancelled ends the playtest"] = function()
	local Scope = loadPlugin("Exec/Scope")
	local Deadline = loadPlugin("Exec/Deadline")
	local deadline = Deadline.In(nil)
	local Session, asked = window({ status = {} })
	Scope.Adopt(Scope.Root(deadline, 0))
	local launched = Session.Launch({ players = 1, copied = function(): string?
		Deadline.Cancel(deadline)
		return nil
	end })
	assert(not launched.open and launched.problem and table.find(asked, "stop"))
end

return Spec
