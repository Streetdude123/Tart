--!strict

local ReplicatedStorage = game:GetService("ReplicatedStorage")
local TweenService = game:GetService("TweenService")

local Analytics = require(script.Parent.Analytics)

local STAGES = { "Opening parade", "Rowing heats", "Net throwing", "Lantern supper", "Closing song" }
local GAP = 0.15

local jump = ReplicatedStorage:WaitForChild("Remotes"):WaitForChild("JumpToStage") :: RemoteEvent
local banner = ReplicatedStorage:WaitForChild("Remotes"):WaitForChild("RegattaBanner") :: RemoteEvent
local strings = workspace:WaitForChild("Regatta"):WaitForChild("Lights")
local random = Random.new()
local visit = 0

local function hang(index: number, isLit: boolean)
	local bulb = Instance.new("Part")
	bulb.Name = "Bulb"
	bulb.Shape = Enum.PartType.Ball
	bulb.Anchored = true
	bulb.Size = Vector3.one * 2
	bulb.Position = Vector3.new(100 + index * 4, 12, -100)
	bulb.Color = if isLit then Color3.fromRGB(255, 210, 90) else Color3.fromRGB(50, 50, 55)
	bulb.Material = if isLit then Enum.Material.Neon else Enum.Material.SmoothPlastic
	if isLit then
		local light = Instance.new("PointLight")
		light.Range = 10
		light.Parent = bulb
	end
	bulb.Transparency = 1
	bulb.Parent = strings
	TweenService:Create(bulb, TweenInfo.new(0.3), { Transparency = 0 }):Play()
end

jump.OnServerEvent:Connect(function(player: Player, stage: unknown)
	local title = STAGES[stage :: number]
	if not title then return end
	visit += 1
	local own = visit
	strings:ClearAllChildren()
	local text = `{title}: {random:NextInteger(100, 999)} guests`
	banner:FireAllClients(text)
	local bulbs = {}
	for index = 1, 12 do
		bulbs[index] = index <= 2 or (index > 3 and random:NextNumber() < 0.5)
	end
	random:Shuffle(bulbs)
	local lit = 0
	for index, isLit in bulbs do
		task.wait(GAP)
		if visit ~= own then return end
		hang(index, isLit)
		if isLit then lit += 1 end
	end
	Analytics.send("regatta", { stage = stage, banner = text, lit = lit })
end)
