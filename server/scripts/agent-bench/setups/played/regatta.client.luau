--!strict

local player = game:GetService("Players").LocalPlayer :: Player
local banner = game:GetService("ReplicatedStorage"):WaitForChild("Remotes"):WaitForChild("RegattaBanner") :: RemoteEvent
local label = player:WaitForChild("PlayerGui"):WaitForChild("Regatta"):WaitForChild("Banner") :: TextLabel

banner.OnClientEvent:Connect(function(text: string)
	label.Text = text
end)
