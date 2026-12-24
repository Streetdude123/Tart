--!strict

local ReplicatedStorage = game:GetService("ReplicatedStorage")

local OddValues = require(ReplicatedStorage:WaitForChild("OddValues"))

local remotes = ReplicatedStorage:WaitForChild("Remotes")

local round = 0
while true do
	round += 1;
	(remotes:WaitForChild("Plain") :: RemoteEvent):FireServer("tick", round)
	local count, values = OddValues();
	(remotes:WaitForChild("Odd") :: RemoteEvent):FireServer(table.unpack(values, 1, count))
	local doubled = (remotes:WaitForChild("Named") :: RemoteFunction):InvokeServer(round)
	assert(doubled == round * 2, "Named answered wrong")
	local length = (remotes:WaitForChild("Anonymous") :: RemoteFunction):InvokeServer("hello")
	assert(length == 5, "Anonymous answered wrong")
	task.wait(0.5)
end
