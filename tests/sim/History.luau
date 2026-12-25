--!strict

-- ChangeHistoryService over one simulated place, as measured in Studio 0.751 (mise run live -- --only undo-engine asks again):
-- - one recording at a time in all of Studio, whichever plugin or person has it, and Finish raises without one
-- - changes are one stream: finishing any recording takes in everything since the last step, whoever changed it
-- - a recording with no changes leaves no step but still clears the redo, and Append makes a step like Commit
-- - a Cancelled recording is taken back and can be redone
-- - something made and gone again leaves no step, but a property or tag set and set back does
-- - Source and Archivable aren't tracked, nor is anything under an instance that isn't Archivable
-- - an instance that was Destroy()ed doesn't come back, nor does anything in it, and Studio warns of each that is locked

local task = require("@lune/task")

local PluginLinks = require("./PluginLinks")
local Scripts = require("./Scripts")
local broken = require("./broken")

local History = {}

type Change = { instance: any, key: string, before: any, after: any }
type Step = { name: string, changes: { Change } }

-- `isDeferred` is a place whose signals come after the code that caused them.
function History.new(place: any, isDeferred: boolean?): any
	local stream: { Change } = {}
	local undo: { Step }, redo: { Step } = {}, {}
	local recording: { id: string, name: string }? = nil
	local ids, isPlaying = 0, false

	local function signal(): any
		local made = PluginLinks.signal()
		local fire = made.fire
		if isDeferred then made.fire = function(...: any) task.defer(fire, ...) end end
		return made
	end
	local signals = { ItemChanged = signal(), DescendantAdded = signal(), DescendantRemoving = signal() }
	-- `warned` hears what Studio prints.
	local service: any = { signals = signals, warned = function(_: string) end }
	service.Instance = { new = function(className: string): any
		local made = Scripts.new(className, className)
		if className == "BindableEvent" then
			local event = signal()
			rawset(made, "Event", event)
			rawset(made, "Fire", function(_: any, ...: any) event.fire(...) end)
		end
		return made
	end }

	local function eachIn(instance: any, fire: (instance: any) -> ())
		fire(instance)
		for _, child in table.clone(rawget(instance, "children")) do
			eachIn(child, fire)
		end
	end

	rawset(place, "onLeaving", function(instance: any)
		eachIn(instance, signals.DescendantRemoving.fire)
	end)
	rawset(place, "onChange", function(instance: any, key: string, before: any, after: any)
		signals.ItemChanged.fire(instance, key)
		if key == "Parent" then
			local wasIn, isIn = before and Scripts.root(before) == place, after and Scripts.root(after) == place
			if isIn and not wasIn then eachIn(instance, signals.DescendantAdded.fire) end
		end
		local at: any = instance
		while at do
			if rawget(at, "raw").Archivable == false then return end
			at = at.Parent
		end
		if isPlaying or key == "Source" or key == "Archivable" then return end
		table.insert(stream, { instance = instance, key = key, before = before, after = after })
	end)

	local function play(changes: { Change }, isBack: boolean)
		isPlaying = true
		for index = 1, #changes do
			local change = changes[if isBack then #changes + 1 - index else index]
			local ok, problem = pcall(function()
				change.instance[change.key] = if isBack then change.before else change.after
			end)
			if not ok then service.warned((string.gsub(tostring(problem), "^.-(The Parent property)", "%1"))) end
		end
		isPlaying = false
	end

	-- What came and went since the last step is as if it had never been.
	local function taken(): { Change }
		local seen: { [any]: boolean }, passing: { [any]: boolean } = {}, {}
		for _, change in stream do
			if seen[change.instance] then continue end
			seen[change.instance] = true
			passing[change.instance] = change.key == "Parent" and change.before == nil and Scripts.root(change.instance) ~= place
		end
		local changes: { Change } = {}
		for _, change in stream do
			if not passing[change.instance] then table.insert(changes, change) end
		end
		stream = {}
		return changes
	end

	function service.TryBeginRecording(_: any, name: string): string?
		if recording then return nil end
		ids += 1
		recording = { id = tostring(ids), name = name }
		return tostring(ids)
	end
	function service.IsRecordingInProgress(_: any, id: string?): boolean
		return recording ~= nil and (id == nil or recording.id == id)
	end
	function service.FinishRecording(_: any, id: string, operation: any)
		local open = recording
		operation = string.match(tostring(operation), "%w+$")
		if not open or operation ~= "Cancel" and open.id ~= id then error("no such recording") end
		recording = nil
		table.clear(redo)
		local step: Step = { name = open.name, changes = taken() }
		if #step.changes == 0 and not broken("empty recordings leave a step") then return end
		if operation == "Cancel" then
			play(step.changes, true)
			table.insert(redo, step)
		else
			table.insert(undo, step)
		end
	end
	function service.GetCanUndo(): (boolean, string?)
		local last = undo[#undo]
		return last ~= nil, if last then last.name else nil
	end
	function service.GetCanRedo(): (boolean, string?)
		local last = redo[#redo]
		return last ~= nil, if last then last.name else nil
	end
	function service.Undo()
		local last = table.remove(undo) or error("nothing to undo")
		play(last.changes, true)
		table.insert(redo, last)
	end
	function service.Redo()
		local last = table.remove(redo) or error("nothing to redo")
		play(last.changes, false)
		table.insert(undo, last)
	end
	function service.SetWaypoint(_: any, name: string)
		if not recording then service:FinishRecording(service:TryBeginRecording(name), "Commit") end
	end
	-- Every step's name, for the specs.
	function service.names(): { string }
		local names: { string } = {}
		for _, step in undo do
			table.insert(names, step.name)
		end
		return names
	end
	return service
end

return History
