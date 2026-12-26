--!strict

local RunService = game:GetService("RunService")
local UserInputService = game:GetService("UserInputService")

local player = game:GetService("Players").LocalPlayer :: Player
local bell = game:GetService("ReplicatedStorage"):WaitForChild("Remotes"):WaitForChild("Bell") :: RemoteEvent
local panel = player:WaitForChild("PlayerGui"):WaitForChild("BellShop"):WaitForChild("Panel")
local hint = panel:WaitForChild("Hint") :: TextLabel
local stages: { any } = { panel:WaitForChild("Spot"), panel:WaitForChild("Groove"), panel:WaitForChild("Track") }
local handle = stages[3]:WaitForChild("Handle") :: Frame

local stage = 1
local frame = 0
local path: { any }? = nil
local REST = handle.Position

local function isPress(input: InputObject): boolean
	return input.UserInputType == Enum.UserInputType.MouseButton1 or input.UserInputType == Enum.UserInputType.Touch
end

local function add(input: InputObject)
	local target = stages[stage]
	if not path or not target then return end
	local middle = target.AbsolutePosition + target.AbsoluteSize / 2
	local at = Vector2.new(input.Position.X, input.Position.Y) - middle
	table.insert(path, { x = at.X, y = at.Y, t = os.clock(), frame = frame })
	if stage == 3 then handle.Position = UDim2.new(0.5, 0, 0.5, math.clamp(at.Y, -75, 75)) end
end

RunService.RenderStepped:Connect(function()
	frame += 1
end)
UserInputService.InputBegan:Connect(function(input: InputObject)
	if not isPress(input) then return end
	path = {}
	add(input)
end)
UserInputService.InputChanged:Connect(function(input: InputObject)
	if input.UserInputType == Enum.UserInputType.MouseMovement or input.UserInputType == Enum.UserInputType.Touch then add(input) end
end)
UserInputService.InputEnded:Connect(function(input: InputObject)
	if not isPress(input) or not path then return end
	add(input)
	bell:FireServer(path)
	path = nil
	handle.Position = REST
end)
bell.OnClientEvent:Connect(function(now: number, text: string)
	stage = now
	hint.Text = text
	for index, target in stages do
		target.Visible = index == now
	end
end)
