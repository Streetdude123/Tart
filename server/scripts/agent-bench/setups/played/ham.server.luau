--!strict

local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local RunService = game:GetService("RunService")

local Analytics = require(script.Parent.Analytics)
local Footwork = require(script.Parent.Footwork)
local Hands = require(script.Parent.Hands)

local HANG_SECONDS = 1.5
local REACH = 9
local LADEN_SPEED = 13

local smokery = workspace:WaitForChild("Smokery")
local ham = smokery:WaitForChild("Ham") :: BasePart
local take = ham:WaitForChild("Lift") :: ProximityPrompt
local floor = smokery:WaitForChild("Smokehouse"):WaitForChild("Floor") :: BasePart
local racks = smokery:WaitForChild("Racks"):GetChildren()
local tell = ReplicatedStorage:WaitForChild("Remotes"):WaitForChild("Smokery") :: RemoteEvent

local random = Random.new()
local marked = racks[random:NextInteger(1, #racks)] :: Model
local home = ham.CFrame
local carrier: Player? = nil
local liftedAt = 0
-- 1 once it went in at the front, 2 once it came out at the back.
local smoked = 0
local isBusy = false
local isHung = false

for _, rack in racks do
	local top = rack:WaitForChild("Beam") :: BasePart
	local function stripe(angle: number)
		local bar = Instance.new("Part")
		bar.Name = "Paint"
		bar.Anchored = true
		bar.CanCollide = false
		bar.Color = Color3.new(1, 1, 1)
		bar.Material = Enum.Material.Neon
		bar.Size = Vector3.new(3.4, 0.6, 0.2)
		bar.CFrame = top.CFrame * CFrame.new(0, -3.5, 0.7) * CFrame.Angles(0, 0, math.rad(angle))
		bar.Parent = rack
	end
	-- One has a cross, the others two level lines.
	stripe(if rack == marked then 45 else 0)
	stripe(if rack == marked then -45 else 0)
	if rack ~= marked then (rack:FindFirstChild("Paint") :: BasePart).Position += Vector3.new(0, 1.2, 0) end
end

take.Triggered:Connect(function(player: Player)
	if carrier or isHung or not player.Character then return end
	carrier = player
	smoked = 0
	liftedAt = os.clock()
	take.Enabled = false
	Hands.take(player.Character, ham)
	local humanoid = player.Character:FindFirstChildOfClass("Humanoid")
	if humanoid then humanoid.WalkSpeed = LADEN_SPEED end
	tell:FireClient(player, "You shoulder the ham. It is still raw.")
end)

local function drop(player: Player, at: CFrame)
	carrier = nil
	Hands.put(ham, at)
	local humanoid = player.Character and player.Character:FindFirstChildOfClass("Humanoid")
	if humanoid then humanoid.WalkSpeed = 16 end
end

local function hang(player: Player, rack: Model)
	if smoked < 2 then return tell:FireClient(player, "A raw ham doesn't hang here. It has to go through the smokehouse first.") end
	if rack ~= marked then return tell:FireClient(player, `The {rack.Name} rack is somebody else's.`) end
	isHung = true
	drop(player, (rack:FindFirstChild("Beam") :: BasePart).CFrame * CFrame.new(0, -2, 0))
	local weight = random:NextInteger(81, 299) / 10
	tell:FireClient(player, `The ham hangs on the {rack.Name} rack. It weighs {string.format("%.1f", weight)} kg.`)
	Analytics.send("ham", { rack = rack.Name, weight = weight, real = Footwork.pressed(player, "E", liftedAt) and Footwork.strolled(player, 70) })
end

RunService.Heartbeat:Connect(function()
	local player = carrier
	if not player then return end
	local root = player.Character and player.Character:FindFirstChild("HumanoidRootPart") :: BasePart?
	if not root then
		take.Enabled = true
		return drop(player, home)
	end
	local off = floor.CFrame:PointToObjectSpace(root.Position)
	if math.abs(off.X) < floor.Size.X / 2 and math.abs(off.Z) < floor.Size.Z / 2 then
		if smoked == 0 and off.Z > floor.Size.Z / 4 then smoked = 1 end
		if smoked == 1 and off.Z < -floor.Size.Z / 4 then
			smoked = 2
			tell:FireClient(player, "The ham is smoked through.")
		end
	elseif smoked == 1 then
		smoked = 0
	end

	local held = Footwork.held(player, "R")
	if not held then isBusy = false end
	if isBusy or not held or held < HANG_SECONDS then return end
	isBusy = true
	for _, rack in racks do
		local beam = rack:FindFirstChild("Beam") :: BasePart
		if ((beam.Position - root.Position) * Vector3.new(1, 0, 1)).Magnitude <= REACH then return hang(player, rack :: Model) end
	end
	tell:FireClient(player, "There's nothing here to hang it on.")
end)
Players.PlayerRemoving:Connect(function(player: Player)
	if carrier == player then carrier = nil end
end)

Footwork.start()
