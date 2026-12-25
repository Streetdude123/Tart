-- Edit mode: what one Undo does after playtest's scripts has written a replacement and put the original back.
-- "original" or "gone" is safe; "replacement" means the person's Ctrl+Z brings a replacement back.
local history = game:GetService("ChangeHistoryService")
local script = Instance.new("ModuleScript")
script.Name = "TartUndoProbe"
history:SetWaypoint("Tart undo probe: before")
script.Source = "return 'original'"
script.Parent = game:GetService("ServerStorage")
-- Undo can reach no further back than this step, so nothing of the person's is undone.
history:SetWaypoint("Tart undo probe: made")
script.Source = "return 'replacement'"
task.wait(0.5)
script.Source = "return 'original'"
task.wait(0.5)
local ok, problem = pcall(function() history:Undo() end)
task.wait(0.2)
local after = if not script.Parent then "gone" else string.match(script.Source, "'(%w+)'")
script:Destroy()
history:SetWaypoint("Tart undo probe: cleared")
return { after = after, problem = if ok then nil else tostring(problem) }
