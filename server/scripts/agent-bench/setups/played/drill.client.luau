--!strict

local player = game:GetService("Players").LocalPlayer :: Player
local drill = game:GetService("ReplicatedStorage"):WaitForChild("Remotes"):WaitForChild("Drill") :: RemoteEvent
local button = player:WaitForChild("PlayerGui"):WaitForChild("SignalRoom"):WaitForChild("StartDrill") :: TextButton

button.Activated:Connect(function(input: InputObject?)
	drill:FireServer(if input then input.UserInputType.Name else "code")
end)
