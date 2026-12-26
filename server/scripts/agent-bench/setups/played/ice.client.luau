--!strict

local player = game:GetService("Players").LocalPlayer :: Player
local takeIce = game:GetService("ReplicatedStorage"):WaitForChild("Remotes"):WaitForChild("TakeIce") :: RemoteEvent
local button = player:WaitForChild("PlayerGui"):WaitForChild("IceHouse"):WaitForChild("Take") :: TextButton

local COOLDOWN = 3
local isWaiting = false

button.Activated:Connect(function()
	if isWaiting then return end
	isWaiting = true
	takeIce:FireServer()
	button.Text = "Wait..."
	task.wait(COOLDOWN)
	button.Text = "Take a block of ice"
	isWaiting = false
end)
