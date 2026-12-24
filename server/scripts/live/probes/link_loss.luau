-- How long after now the last playtest link is gone.
local service = game:GetService("PluginConnectionService")
local startedAt = os.clock()
while #service:GetPluginConnectionsOfType(Enum.PluginConnectionTargetType.Test) > 0 do
	if os.clock() - startedAt > 15 then return -1 end
	task.wait()
end
return os.clock() - startedAt
