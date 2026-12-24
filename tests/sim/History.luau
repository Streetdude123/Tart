--!strict

-- ChangeHistoryService over one simulated place.
--
-- From its docs: one recording per plugin and nil for a second, Finish raises without one, Append joins the step before,
-- Undo raises with nothing to undo, and nothing works in a playtest. From Roblox staff on the DevForum: changes are one
-- stream, so a recording takes in everyone's and whatever nobody recorded before it (2512500, 2821409), an instance
-- that was Destroy()ed doesn't come back (3980341), and Source isn't tracked at all (4590702).
-- Guesses until live/undo.mjs has run: a recording with no changes leaves no step, and Undo is done when it returns.

local Scripts = require("./Scripts")
local broken = require("./broken")

local History = {}

type Change = { instance: any, key: string, before: any, after: any }
type Step = { name: string, changes: { Change } }

function History.new(place: any): any
	local stream: { Change } = {}
	local undo: { Step }, redo: { Step } = {}, {}
	local recording: { id: string, name: string }? = nil
	local ids, isPlaying = 0, false

	rawset(place, "onChange", function(instance: any, key: string, before: any, after: any)
		if isPlaying or key == "Source" then return end
		table.insert(stream, { instance = instance, key = key, before = before, after = after })
	end)

	local function play(changes: { Change }, isBack: boolean)
		isPlaying = true
		for index = 1, #changes do
			local change = changes[if isBack then #changes + 1 - index else index]
			-- Studio logs that a destroyed instance's Parent is locked, and goes on.
			pcall(function()
				change.instance[change.key] = if isBack then change.before else change.after
			end)
		end
		isPlaying = false
	end

	local service: any = { isTesting = false, begun = 0 }
	function service.TryBeginRecording(_: any, name: string): string?
		if recording or service.isTesting then return nil end
		ids += 1
		service.begun += 1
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
		local changes = stream
		stream = {}
		if #changes == 0 and not broken("empty recordings leave a step") then return end
		if operation == "Cancel" then return play(changes, true) end
		table.clear(redo)
		local before = undo[#undo]
		if operation == "Append" and before then
			table.move(changes, 1, #changes, #before.changes + 1, before.changes)
		else
			table.insert(undo, { name = open.name, changes = changes })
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
		if #stream > 0 then service.person(name) end
	end
	-- What a person does with Studio's own tools, which don't wait for a plugin's recording.
	function service.person(name: string)
		table.insert(undo, { name = name, changes = stream })
		stream = {}
		table.clear(redo)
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

-- A playtest's, which is disabled.
function History.none(): any
	local service = History.new(Scripts.new("DataModel", "none"))
	service.isTesting = true
	return service
end

return History
