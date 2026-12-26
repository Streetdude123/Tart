-- What ChangeHistoryService does where its docs are silent. Naming it here keeps Tart's own recording out of the way.
local History = game:GetService("ChangeHistoryService")
local COMMIT, CANCEL, APPEND = Enum.FinishRecordingOperation.Commit, Enum.FinishRecordingOperation.Cancel, Enum.FinishRecordingOperation.Append
local EMPTY_ROUNDS = 20
local home = Instance.new("Folder")
home.Name = "LiveUndo"
home.Parent = game:GetService("ServerStorage")

local names = 0
local function record(change, operation)
	names += 1
	local name = "Live undo " .. names
	local id = History:TryBeginRecording(name)
	if not id then error("no recording") end
	local ok, problem = pcall(change)
	History:FinishRecording(id, operation or COMMIT)
	if not ok then error(problem) end
	return name
end
local function nothing() end
local function add(name, parent)
	local part = Instance.new("Part")
	part.Name = name
	part.Parent = parent or home
	return part
end
local function has(name) return home:FindFirstChild(name) ~= nil end
local function top()
	local can, name = History:GetCanUndo()
	return if can then name else nil
end
-- "at once", "after a wait" or "never".
local function comesTrue(check)
	if check() then return "at once" end
	task.wait(0.3)
	return if check() then "after a wait" else "never"
end

local answers = {}
local function ask(name, question)
	record(nothing)
	local ok, answer = pcall(question)
	answers[name] = if ok then tostring(answer) else "raised " .. tostring(answer)
	if History:IsRecordingInProgress() then History:FinishRecording("", CANCEL) end
end

ask("emptyLeavesStep", function()
	local name = record(nothing)
	return top() == name
end)
ask("emptyKeepsRedo", function()
	record(function() add("Redo") end)
	History:Undo()
	record(nothing)
	return (History:GetCanRedo())
end)
ask("stepIsOnTop", function()
	local name = record(function() add("Top") end)
	return comesTrue(function() return top() == name end)
end)
ask("undoTakesBack", function()
	record(function() add("Undone") end)
	History:Undo()
	return comesTrue(function() return not has("Undone") end)
end)
ask("undoLeavesTop", function()
	local name = record(function() add("Popped") end)
	History:Undo()
	return comesTrue(function() return top() ~= name end)
end)
ask("cancelTakesBack", function()
	record(function() add("Cancelled") end, CANCEL)
	return comesTrue(function() return not has("Cancelled") end)
end)
ask("undoWhileRecording", function()
	record(function() add("Under") end)
	record(function() History:Undo() end)
	return has("Under")
end)
ask("secondRecording", function()
	local second
	record(function() second = History:TryBeginRecording("Live second") end)
	return second
end)
for how, operation in { Undo = COMMIT, Cancel = CANCEL } do
	local function back(change)
		record(change, operation)
		if operation == COMMIT then History:Undo() end
		task.wait(0.1)
	end
	ask("othersKeptBy" .. how, function()
		task.delay(0.05, add, "Others" .. how)
		back(function() task.wait(0.15) end)
		return has("Others" .. how)
	end)
	ask("earlierKeptBy" .. how, function()
		add("Earlier" .. how)
		back(function() add("Mine") end)
		return has("Earlier" .. how)
	end)
	ask("separatedKeptBy" .. how, function()
		add("Separated" .. how)
		record(nothing)
		back(function() add("Mine") end)
		return has("Separated" .. how)
	end)
	ask("destroyedBackAfter" .. how, function()
		local old = add("Destroyed" .. how)
		record(nothing)
		back(function() old:Destroy() end)
		return has("Destroyed" .. how)
	end)
	ask("clearedBackAfter" .. how, function()
		local box = add("Box" .. how)
		add("Inside", box)
		record(nothing)
		back(function() box:ClearAllChildren() end)
		return box:FindFirstChild("Inside") ~= nil
	end)
	ask("unparentedBackAfter" .. how, function()
		local old = add("Unparented" .. how)
		record(nothing)
		back(function() old.Parent = nil end)
		return has("Unparented" .. how)
	end)
	ask("sourceBackAfter" .. how, function()
		local module = Instance.new("ModuleScript")
		module.Source = "return 1"
		module.Parent = home
		record(nothing)
		back(function() module.Source = "return 2" end)
		return module.Source == "return 1"
	end)
end
ask("destroyedRefusesParent", function()
	local box = add("Box")
	local inside, moved = add("Inside", box), add("Moved")
	box:Destroy()
	moved.Parent = nil
	local function isLocked(instance)
		local _, problem = pcall(function() instance.Parent = instance end)
		return string.find(problem, "is locked", 1, true) ~= nil
	end
	return isLocked(box) and isLocked(inside) and not isLocked(moved) and moved.Parent == nil
end)
local isImmediate = false
local event = Instance.new("BindableEvent")
event.Event:Connect(function() isImmediate = true end)
event:Fire()
answers.signals = if isImmediate then "immediate" else "deferred"
ask("removalsHeard", function()
	local box = add("Box")
	add("Inside", box)
	local heard, isIn = 0, 0
	local connection = game.DescendantRemoving:Connect(function(instance)
		heard += 1
		if instance:IsDescendantOf(home) then isIn += 1 end
	end)
	box:Destroy()
	task.wait()
	connection:Disconnect()
	return heard == 2 and (isIn == 2 or not isImmediate)
end)
ask("editorSourceBackAfterUndo", function()
	local module = Instance.new("ModuleScript")
	module.Source = "return 1"
	module.Parent = home
	record(nothing)
	record(function() game:GetService("ScriptEditorService"):UpdateSourceAsync(module, function() return "return 2" end) end)
	History:Undo()
	task.wait(0.1)
	return module.Source == "return 1"
end)
ask("movesHeardAsRemovals", function()
	local box, part = add("Box"), add("Part")
	local heard = false
	local connection = game.DescendantRemoving:Connect(function() heard = true end)
	part.Parent = box
	task.wait()
	connection:Disconnect()
	return heard
end)
ask("sourceHeard", function()
	local module = Instance.new("ModuleScript")
	module.Parent = home
	local heard = false
	local connection = game.ItemChanged:Connect(function(instance, property)
		if instance == module and property == "Source" then heard = true end
	end)
	module.Source = "return 2"
	task.wait()
	connection:Disconnect()
	return heard
end)
ask("archivableBackAfterUndo", function()
	local part = add("Part")
	record(nothing)
	local name = record(function() part.Archivable = false end)
	if top() == name then History:Undo() end
	return part.Archivable
end)
ask("unarchivableMovedOutComesBack", function()
	local part = Instance.new("Part")
	part.Archivable = false
	part.Name = "Loose"
	part.Parent = home
	record(nothing)
	record(function() part.Parent = nil end)
	pcall(History.Undo, History)
	return has("Loose")
end)
ask("appendJoins", function()
	local first = record(function() add("First") end)
	record(function() add("Second") end, APPEND)
	local isSame = top() == first
	History:Undo()
	task.wait(0.1)
	return isSame and not has("First") and not has("Second")
end)
ask("tagPutBackLeavesStep", function()
	local part = add("Tagged")
	record(nothing)
	local name = record(function()
		part:AddTag("LiveUndo")
		part:RemoveTag("LiveUndo")
	end)
	return top() == name
end)
ask("unarchivableTracked", function()
	local name = record(function()
		local part = Instance.new("Part")
		part.Archivable = false
		part.Parent = home
	end)
	return top() == name
end)
local startedAt = os.clock()
for _ = 1, EMPTY_ROUNDS do
	record(nothing)
end
answers.emptyMs = (os.clock() - startedAt) * 1000 / EMPTY_ROUNDS

home:Destroy()
return answers
