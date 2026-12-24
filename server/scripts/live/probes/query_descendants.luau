local class = "LuaSourceContainer"
local services = { "Workspace", "ReplicatedFirst", "ReplicatedStorage", "ServerScriptService", "StarterGui", "StarterPlayer" }
local loopSeconds, querySeconds = 0, 0
local looped, queried, different = 0, 0, 0
for _, name in services do
	local service = game:GetService(name)
	local startedAt = os.clock()
	local expected: { [Instance]: boolean } = {}
	for _, descendant in service:GetDescendants() do
		if descendant:IsA(class) then
			expected[descendant] = true
			looped += 1
		end
	end
	loopSeconds += os.clock() - startedAt

	startedAt = os.clock()
	local found = service:QueryDescendants(class)
	querySeconds += os.clock() - startedAt
	queried += #found
	for _, descendant in found do
		if expected[descendant] then
			expected[descendant] = nil
		else
			different += 1
		end
	end
	for _ in expected do
		different += 1
	end
end
return { looped = looped, queried = queried, different = different, loopMs = loopSeconds * 1000, queryMs = querySeconds * 1000 }
