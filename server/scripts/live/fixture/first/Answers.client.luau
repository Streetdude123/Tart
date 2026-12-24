--!strict

-- Here because the debugger reaches it: a client runs copies of what StarterPlayer holds.
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local ask = ReplicatedStorage:WaitForChild("Remotes"):WaitForChild("Ask") :: RemoteFunction

local function answer(round: number): number
	return round + 1000
end

ask.OnClientInvoke = answer
