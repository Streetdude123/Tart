--!strict

local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local OddValues = require(ReplicatedStorage:WaitForChild("OddValues"))
local TextSamples = require(ReplicatedStorage:WaitForChild("TextSamples"))

local remotes = ReplicatedStorage:WaitForChild("Remotes")
local playerGui = (Players.LocalPlayer :: Player):WaitForChild("PlayerGui")

TextSamples(playerGui:WaitForChild("HUD"), 24, 220)

local surface = Instance.new("SurfaceGui")
surface.Name = "BoardText"
surface.Adornee = workspace:WaitForChild("Board") :: BasePart
surface.Face = Enum.NormalId.Front
surface.SizingMode = Enum.SurfaceGuiSizingMode.PixelsPerStud
surface.PixelsPerStud = 50
surface.LightInfluence = 0
surface.Parent = playerGui
TextSamples(surface, 520, 380)

local round = 0
while true do
	round += 1;
	(remotes:WaitForChild("Plain") :: RemoteEvent):FireServer("tick", round)
	local count, values = OddValues();
	(remotes:WaitForChild("Odd") :: RemoteEvent):FireServer(table.unpack(values, 1, count))
	local doubled = (remotes:WaitForChild("Named") :: RemoteFunction):InvokeServer(round)
	assert(doubled == round * 2, "Named answered wrong")
	local length = (remotes:WaitForChild("Anonymous") :: RemoteFunction):InvokeServer("hello")
	assert(length == 5, "Anonymous answered wrong")
	task.wait(0.5)
end
