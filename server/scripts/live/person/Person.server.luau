--!strict

-- A second plugin, which edits the fixture as Studio's own dragger does: with a recording of its own, whatever Tart is
-- doing. It sleeps in every other place, and answers the undo checks through a BindableFunction in CoreGui.

local RunService = game:GetService("RunService")
if not RunService:IsEdit() then return end
local giveUpAt = os.clock() + 20
while not string.find(game.Name, "^TartLiveFixture") do
	if os.clock() > giveUpAt then return end
	task.wait()
end

local History = game:GetService("ChangeHistoryService")
local hands = Instance.new("BindableFunction")
hands.Name = "TartLivePerson"
hands.Archivable = false
local last: any = nil

-- "records" as the dragger does, "doesn't" as a careless plugin does, and "types" in a script's editor.
hands.OnInvoke = function(how: string, seconds: number): any
	if how == "last" then return last end
	last = nil
	if how == "types" then
		local editor: any = game:GetService("ScriptEditorService")
		local target = (game:GetService("ServerScriptService") :: any).Typed
		editor:OpenScriptDocumentAsync(target)
		return { editor:FindScriptDocument(target):EditTextAsync("-- typed\n", 1, 1, 1, 1) }
	end
	task.delay(seconds, function()
		local home: any = game:GetService("ServerStorage"):FindFirstChild("LiveUndoSteps")
		local id = if how == "records" then History:TryBeginRecording("Person") else nil
		local part = Instance.new("Part")
		part.Name = "Person"
		part.Parent = home
		if id then History:FinishRecording(id, Enum.FinishRecordingOperation.Commit) end
		local can, top = History:GetCanUndo()
		last = { recorded = id ~= nil, top = if can then top else "" }
	end)
	return nil
end
hands.Parent = game:GetService("CoreGui")
plugin.Unloading:Connect(function()
	hands:Destroy()
end)
