-- The top of the person's undo history, and what the undo checks made. Naming ChangeHistoryService keeps Tart from recording.
local History = game:GetService("ChangeHistoryService")
local home = game:GetService("ServerStorage"):FindFirstChild("LiveUndoSteps")
if ARGS.clear then
	if home then home:Destroy() end
	home = Instance.new("Folder")
	home.Name = "LiveUndoSteps"
	home.Parent = game:GetService("ServerStorage")
	return true
end
if ARGS.add then
	local part = Instance.new("Part")
	part.Name = ARGS.add
	part.Parent = home
end
if ARGS.remove then
	home:Destroy()
	return true
end
local names = {}
for _, child in home:GetChildren() do
	names[child.Name] = (names[child.Name] or 0) + 1
end
local can, name = History:GetCanUndo()
return { top = if can then name else "", made = names, open = History:IsRecordingInProgress() }
