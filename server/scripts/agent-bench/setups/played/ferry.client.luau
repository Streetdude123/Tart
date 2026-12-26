--!strict

local UserInputService = game:GetService("UserInputService")

local player = game:GetService("Players").LocalPlayer :: Player
local ticket = game:GetService("ReplicatedStorage"):WaitForChild("Remotes"):WaitForChild("Ticket") :: RemoteEvent
local board = player:WaitForChild("PlayerGui"):WaitForChild("Departures"):WaitForChild("Board") :: TextLabel

UserInputService.InputBegan:Connect(function(input: InputObject)
	if input.KeyCode == Enum.KeyCode.F then ticket:FireServer() end
end)
ticket.OnClientEvent:Connect(function(text: string)
	board.Text = text
end)
