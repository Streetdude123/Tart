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
		}, Conditions = {}, Crashes = { Stop = function() end }, Loans = { ReturnAll = function() end } },
		globals = { game = { GetService = function(): any
			return { ExecutePlayModeAsync = function()
				error("already playing")
			end }
		end } },
	})
	local overs = 0
	local failure = Session.Start(1, function()
		overs += 1
	end)
	assert(failure and string.find(failure, "Studio couldn't start the playtest: .*already playing"), failure)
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
	local failure: string? = nil
	task.spawn(function()
		Scope.Adopt(Scope.Root(deadline, 0))
		failure = Session.Start(2)
	end)
	assert(failure and ended.id == "t1" and ended.reason == failure)
end

return Spec
