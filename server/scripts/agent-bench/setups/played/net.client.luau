--!strict

local RunService = game:GetService("RunService")
local UserInputService = game:GetService("UserInputService")

local player = game:GetService("Players").LocalPlayer :: Player
local net = game:GetService("ReplicatedStorage"):WaitForChild("Remotes"):WaitForChild("Net") :: RemoteEvent
local bench = player:WaitForChild("PlayerGui"):WaitForChild("NetLoft"):WaitForChild("Bench")
local note = bench:WaitForChild("Note") :: TextLabel
local work = bench:WaitForChild("Work")
local stages: { any } = { work:WaitForChild("Knots"), work:WaitForChild("Reel"), work:WaitForChild("Peg") }
local spoke = stages[2]:WaitForChild("Wheel") :: Frame
local grip = stages[3]:WaitForChild("Grip") :: Frame
local green = stages[3]:WaitForChild("Green") :: Frame

local stage = 0
local frame = 0
local path: { any }? = nil

local function isPress(input: InputObject): boolean
	return input.UserInputType == Enum.UserInputType.MouseButton1 or input.UserInputType == Enum.UserInputType.Touch
end

local function add(input: InputObject)
	local target = stages[stage]
	if not path or not target then return end
	local at = Vector2.new(input.Position.X, input.Position.Y) - target.AbsolutePosition - target.AbsoluteSize / 2
	table.insert(path, { x = at.X, y = at.Y, t = os.clock(), frame = frame })
	if stage == 2 then spoke.Rotation = math.deg(math.atan2(at.Y, at.X)) end
	if stage == 3 then grip.Position = UDim2.new(0.5, math.clamp(at.X, -150, 150), 0.5, 0) end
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
	if stages[stage] then net:FireServer(path) end
	path = nil
	grip.Position = UDim2.new(0.5, -150, 0.5, 0)
end)
net.OnClientEvent:Connect(function(now: number, text: string, knots: { { number } }, band: number)
	stage = now
	note.Text = text
	for index, target in stages do
		target.Visible = index == now
	end
	for index, at in knots do
		stages[1][`Knot{index}`].Position = UDim2.new(0.5, at[1], 0.5, at[2])
	end
	green.Position = UDim2.new(0.5, band, 0.5, 0)
end)
net:FireServer()
