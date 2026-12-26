--!strict

local player = game:GetService("Players").LocalPlayer :: Player
local remote = game:GetService("ReplicatedStorage"):WaitForChild("Remotes"):WaitForChild("Breakwater") :: RemoteEvent
local label = player:WaitForChild("PlayerGui"):WaitForChild("Keeper"):WaitForChild("Message") :: TextLabel

remote.OnClientEvent:Connect(function(text: string)
	label.Text = text
end)
