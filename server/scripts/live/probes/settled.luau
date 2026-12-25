-- Waits until the other plugins have loaded: what they build meanwhile is part of the next undo step.
local QUIET_SECONDS = 0.5
local lastAt = os.clock()
local deadline = lastAt + 15
local added = game.DescendantAdded:Connect(function()
	lastAt = os.clock()
end)
while os.clock() - lastAt < QUIET_SECONDS and os.clock() < deadline do
	task.wait()
end
added:Disconnect()
return true
