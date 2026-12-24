--!strict

-- Undo steps over the real Runner and Scope, and the simulator's ChangeHistoryService.

local roblox: any = require("@lune/roblox")
local task = require("@lune/task")

local History = require("./sim/History")
local Scripts = require("./sim/Scripts")
local expectContains = require("./expectContains")
local loadPlugin = require("./loadPlugin")

local Spec: { [string]: () -> () } = {}

local function open(): any
	local Deadline = loadPlugin("Exec/Deadline")
	local place = Scripts.new("DataModel", "game")
	local folder = Scripts.new("Folder", "Folder", place)
	local service = History.new(place)
	service.IsEdit = function() return true end
	local game: any = { GetService = function(): any return service end }
	local warned: { string } = {}
	local Steps = loadPlugin("Exec/Steps", { globals = {
		game = game,
		warn = function(text: string) table.insert(warned, text) end,
		Enum = roblox.Enum or { FinishRecordingOperation = { Commit = "Commit", Append = "Append", Cancel = "Cancel" } },
	}, modules = { Scope = loadPlugin("Exec/Scope") } })
	local Runner = loadPlugin("Exec/Runner")
	Runner.Record = Steps.Begin
	local studio: any = { folder = folder, history = service, Steps = Steps, warned = warned, Runner = Runner }
	function studio.part(name: string): any
		return Scripts.new("Part", name, folder)
	end
	function studio.run(code: string, chunk: () -> (), seconds: number?): (boolean, any, string?)
		return Runner.Run(chunk, { deadline = Deadline.In(seconds or 5), code = code })
	end
	function studio.has(name: string): boolean
		return folder:FindFirstChild(name) ~= nil
	end
	function studio.steps(expected: { string })
		local names = table.concat(service.names(), " | ")
		assert(names == table.concat(expected, " | "), `the undo steps are: {names}`)
		assert(not service:IsRecordingInProgress(), "a recording was left open")
	end
	return studio
end

Spec["an edit is one named step, and a read leaves none"] = function()
	local studio = open()
	studio.run("return tart.Count()", function() end)
	studio.run("-- Build a shelf\nlocal x", function()
		studio.part("A")
		task.wait()
		studio.part("B")
	end)
	studio.steps({ "Tart 2: Build a shelf" })
	studio.history:Undo()
	assert(not studio.has("A") and not studio.has("B"))
end

Spec["a run that fails without waiting takes back its own changes and nothing before them"] = function()
	local studio = open()
	local old = studio.part("Old")
	studio.history:FinishRecording(studio.history:TryBeginRecording("Person"), "Commit")
	-- Another plugin that never records.
	studio.part("Unrecorded")
	local ok, problem, note = studio.run("half", function()
		studio.part("Half")
		old.Name = "Renamed"
		error("broken")
	end)
	assert(not ok)
	expectContains(problem, "broken")
	expectContains(note, "rolled back")
	assert(not studio.has("Half") and studio.has("Old") and studio.has("Unrecorded"))
	studio.steps({ "Person", "Changes before Tart 1: half" })

	local _, _, nothing = studio.run("return nil + 1", function()
		error("read failed")
	end)
	assert(nothing == nil, nothing)
end

Spec["a run that waited keeps its changes, so the person's stay too, and says how to take them back"] = function()
	for _, ends in { "fails", "times out" } do
		local studio = open()
		task.delay(0.02, studio.part, "Person")
		local ok, _, note = studio.run("slow", function()
			studio.part("Half")
			task.wait(0.05)
			if ends == "times out" then task.wait(9) end
			error("broken")
		end, 0.2)
		assert(not ok and studio.has("Half") and studio.has("Person"))
		expectContains(note, "tart.Undo()")
		studio.steps({ "Tart 1: slow" })
		assert(studio.Steps.Undo() == "Tart 1: slow" and not studio.has("Half"))
	end
end

Spec["runs that overlap keep a step each, and one that fails takes back only its own"] = function()
	local studio = open()
	local slow = task.spawn(function()
		studio.run("slow", function()
			studio.part("First")
			task.wait(0.05)
			studio.part("Second")
		end)
	end)
	studio.run("read", function() end)
	local _, _, note = studio.run("fails", function()
		studio.part("Failed")
		error("broken")
	end)
	expectContains(note, "rolled back")
	studio.run("quick", function()
		studio.part("Quick")
	end)
	while coroutine.status(slow) ~= "dead" do
		task.wait()
	end
	assert(studio.has("First") and studio.has("Second") and studio.has("Quick") and not studio.has("Failed"))
	studio.steps({ "Tart 1: slow", "Tart 4: quick", "Tart 1: slow" })
end

Spec["a read in the middle of a long edit doesn't cut its step in two"] = function()
	local studio = open()
	task.spawn(studio.run, "slow", function()
		studio.part("First")
		task.wait(0.03)
		studio.part("Second")
	end)
	studio.run("read", function() end)
	task.wait(0.1)
	studio.steps({ "Tart 1: slow" })
end

Spec["code inside a run is part of its step"] = function()
	local studio = open()
	studio.run("outer", function()
		studio.part("Outer")
		pcall(studio.run, "inner", function()
			studio.part("Inner")
			error("broken")
		end)
	end)
	studio.steps({ "Tart 1: outer" })
	assert(studio.has("Inner"))
end

Spec["code that records for itself gets the recording to itself"] = function()
	local studio = open()
	local id: string? = nil
	studio.run('game:GetService("ChangeHistoryService")', function()
		id = studio.history:TryBeginRecording("Mine")
		studio.part("A")
		studio.history:FinishRecording(id, "Commit")
	end)
	assert(id)
	studio.steps({ "Mine" })

	-- One it leaves open is its own business: later code runs without a step, and says so if it fails.
	studio.history:TryBeginRecording("Left open")
	local _, _, note = studio.run("later", function()
		studio.part("B")
		error("broken")
	end)
	expectContains(note, "didn't record")
	assert(studio.history:IsRecordingInProgress() and studio.has("B"))
end

Spec["what a run registered to be put back is put back inside its step"] = function()
	local studio = open()
	local Scope = loadPlugin("Exec/Scope")
	studio.run("temporary", function()
		local part = studio.part("Temporary")
		Scope.OnEnd(function()
			part.Parent = nil
		end)
	end)
	studio.run("read", function() end)
	studio.steps({ "Tart 1: temporary" })
end

Spec["a plugin that unloads mid-run leaves no recording open"] = function()
	local studio = open()
	task.spawn(studio.run, "slow", function()
		studio.part("A")
		task.wait(0.05)
	end)
	loadPlugin("Exec/Scope").CleanAll()
	studio.steps({ "Tart 1: slow" })
	task.wait(0.1)
	assert(#studio.warned == 0, studio.warned[1])
end

Spec["tart.Undo takes back an agent's last step from inside a run, and never the person's"] = function()
	local studio = open()
	studio.run("build", function()
		studio.part("A")
	end)
	local undone: string? = nil
	studio.run("return tart.Undo()", function()
		undone = studio.Steps.Undo()
	end)
	assert(undone == "Tart 1: build" and not studio.has("A"))
	studio.steps({})

	studio.part("Person")
	studio.history:FinishRecording(studio.history:TryBeginRecording("Move"), "Commit")
	local ok, problem = studio.run("return tart.Undo()", studio.Steps.Undo)
	assert(not ok and studio.has("Person"))
	expectContains(problem, '"Move"')
	studio.steps({ "Move" })
end

return Spec
