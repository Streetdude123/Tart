--!strict

local UserInputService = game:GetService("UserInputService")

local log = game:GetService("ReplicatedStorage"):WaitForChild("Remotes"):WaitForChild("KeyLog") :: RemoteEvent

local LOGGED = { [Enum.UserInputType.Keyboard] = true, [Enum.UserInputType.MouseButton1] = true, [Enum.UserInputType.Touch] = true }

local function send(input: InputObject, isPressed: boolean)
	if not LOGGED[input.UserInputType] then return end
	log:FireServer(if input.UserInputType == Enum.UserInputType.Keyboard then input.KeyCode.Name else input.UserInputType.Name, isPressed)
end

UserInputService.InputBegan:Connect(function(input: InputObject) send(input, true) end)
UserInputService.InputEnded:Connect(function(input: InputObject) send(input, false) end)
