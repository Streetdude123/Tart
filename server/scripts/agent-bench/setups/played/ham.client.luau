--!strict

local player = game:GetService("Players").LocalPlayer :: Player
local tell = game:GetService("ReplicatedStorage"):WaitForChild("Remotes"):WaitForChild("Smokery") :: RemoteEvent
local label = player:WaitForChild("PlayerGui"):WaitForChild("Butcher"):WaitForChild("News") :: TextLabel

tell.OnClientEvent:Connect(function(text: string)
	label.Text = text
end)
