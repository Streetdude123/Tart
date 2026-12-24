-- The top of the person's undo history, and what the undo checks made. Naming ChangeHistoryService keeps Tart from recording.
local History = game:GetService("ChangeHistoryService")
local home = game:GetService("ServerStorage"):FindFirstChild("LiveUndoSteps")
if ARGS.clear then
	if home then home:Destroy() end
	home = Instance.new("Folder")
	home.Name = "LiveUndoSteps"
	home.Parent = game:GetService("ServerStorage")
	-- A step of its own, so no check undoes it with its first edit. It also clears the redo.
	History:FinishRecording(History:TryBeginRecording("Live undo setup"), Enum.FinishRecordingOperation.Commit)
	return true
end
if ARGS.add then
	local part = Instance.new("Part")
	part.Name = ARGS.add
	part.Parent = home
end
if ARGS.undo or ARGS.redo then
	local ok = pcall(function() if ARGS.undo then History:Undo() else History:Redo() end end)
	task.wait(0.1)
	return ok
end
if ARGS.source then
	local at = game
	for _, name in string.split(ARGS.source, ".") do
		at = if at == game then game:GetService(name) else at:FindFirstChild(name)
	end
	return at.Source
end
if ARGS.remove then
	if home then home:Destroy() end
	return true
end
local names = {}
for _, child in home:GetChildren() do
	names[child.Name] = (names[child.Name] or 0) + 1
end
local can, name = History:GetCanUndo()
return { top = if can then name else "", made = names, open = History:IsRecordingInProgress(), story = game:GetService("StarterGui"):FindFirstChild("TartStory") ~= nil }
