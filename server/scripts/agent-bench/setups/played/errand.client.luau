--!strict

local player = game:GetService("Players").LocalPlayer :: Player
local say = game:GetService("ReplicatedStorage"):WaitForChild("Remotes"):WaitForChild("Say") :: RemoteEvent
local line = player:WaitForChild("PlayerGui"):WaitForChild("Talk"):WaitForChild("Line") :: TextLabel

say.OnClientEvent:Connect(function(text: string)
	line.Text = text
	line.Visible = true
end)
