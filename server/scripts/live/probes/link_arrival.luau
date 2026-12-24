-- When each playtest link shows up in the edit window, in seconds since this began. ARGS.links is how many to wait for.
local service = game:GetService("PluginConnectionService")
local startedAt = os.clock()
local arrivals: { number } = {}
while #arrivals < ARGS.links and os.clock() - startedAt < 50 do
	for _ = #arrivals + 1, #service:GetPluginConnectionsOfType(Enum.PluginConnectionTargetType.Test) do
		table.insert(arrivals, os.clock() - startedAt)
	end
	task.wait()
end
return arrivals
