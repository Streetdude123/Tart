--!strict

local player = game:GetService("Players").LocalPlayer :: Player
local castOff = game:GetService("ReplicatedStorage"):WaitForChild("Remotes"):WaitForChild("CastOff") :: RemoteEvent
local wheelhouse = player:WaitForChild("PlayerGui"):WaitForChild("Wheelhouse")
local button = wheelhouse:WaitForChild("CastOff") :: TextButton
local course = wheelhouse:WaitForChild("Course") :: TextLabel

button.Activated:Connect(function(input: InputObject?)
	castOff:FireServer(if input then input.UserInputType.Name else "code")
end)
castOff.OnClientEvent:Connect(function(text: string)
	course.Text = text
end)
