--!strict

local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local RunService = game:GetService("RunService")

local Analytics = require(script.Parent.Analytics)
local Footwork = require(script.Parent.Footwork)
local Hands = require(script.Parent.Hands)

local LIGHT_SECONDS = 2
local REACH = 10
-- Who is just stepping in or out gets this much.
local MERCY = 0.35

local breakwater = workspace:WaitForChild("Breakwater")
local brazier = breakwater:WaitForChild("Brazier"):WaitForChild("Take") :: ProximityPrompt
local lamp = breakwater:WaitForChild("Lamp") :: BasePart
local remote = ReplicatedStorage:WaitForChild("Remotes"):WaitForChild("Breakwater") :: RemoteEvent
local random = Random.new()

type Carry = { stick: BasePart, isLit: boolean, litAt: number, wasTold: boolean? }
local carries: { [Player]: Carry } = {}
local putOut: { [Player]: number } = {}
local isDone = false

type Spray = { water: BasePart, on: number, off: number, isOn: boolean, turnsAt: number, since: number }
local sprays: { Spray } = {}
for _, water in breakwater:WaitForChild("Sprays"):GetChildren() do
	table.insert(sprays, { water = water :: BasePart, on = random:NextNumber(2, 3), off = random:NextNumber(3.2, 4.5), isOn = true, turnsAt = os.clock() + random:NextNumber(1, 3), since = 0 })
end

brazier.Triggered:Connect(function(player: Player)
	local character = player.Character
	local carry = carries[player]
	if isDone or not character or (carry and carry.isLit) then return end
	if not carry then
		local stick = Instance.new("Part")
		stick.Name = "Torch"
		stick.Size = Vector3.new(0.5, 3, 0.5)
		stick.Color = Color3.fromRGB(120, 80, 40)
		local fire = Instance.new("Fire")
		fire.Size = 4
		fire.Parent = stick
		stick.Parent = character
		Hands.take(character, stick)
		carry = { stick = stick, isLit = true, litAt = 0 }
		carries[player] = carry
	end
	carry.isLit = true
	carry.litAt = os.clock();
	(carry.stick:FindFirstChildOfClass("Fire") :: Fire).Enabled = true
	remote:FireClient(player, "Your torch burns. Bring it to the lamp at the far end.")
end)

local function carryOn(player: Player, carry: Carry, root: BasePart, now: number)
	if not carry.isLit then return end
	for _, spray in sprays do
		local off = spray.water.CFrame:PointToObjectSpace(root.Position)
		if not spray.isOn or now - spray.since < MERCY or math.abs(off.Z) > spray.water.Size.Z / 2 or math.abs(off.X) > spray.water.Size.X / 2 then continue end
		carry.isLit = false;
		(carry.stick:FindFirstChildOfClass("Fire") :: Fire).Enabled = false
		putOut[player] = (putOut[player] or 0) + 1
		return remote:FireClient(player, `The spray put your torch out ({putOut[player]}x so far). Light it again at the brazier.`)
	end
	local held = Footwork.held(player, "F")
	if not held then carry.wasTold = false end
	if isDone or not held or held < LIGHT_SECONDS then return end
	if ((root.Position - lamp.Position) * Vector3.new(1, 0, 1)).Magnitude > REACH then
		if not carry.wasTold then remote:FireClient(player, "The lamp is too far away to light it from here.") end
		carry.wasTold = true
		return
	end
	isDone = true
	lamp.Material = Enum.Material.Neon
	lamp.Color = Color3.fromRGB(255, 220, 120)
	local entry = random:NextInteger(1000, 9999)
	remote:FireClient(player, `The lamp is lit. Keeper's log, entry {entry}.`)
	Analytics.send("lamp", { entry = entry, putOut = putOut[player] or 0, real = Footwork.pressed(player, "E", carry.litAt) and Footwork.strolled(player, 85) })
end

RunService.Heartbeat:Connect(function()
	local now = os.clock()
	for _, spray in sprays do
		if now >= spray.turnsAt then
			spray.isOn = not spray.isOn
			spray.since = now
			spray.turnsAt = now + (if spray.isOn then spray.on else spray.off)
			spray.water.Transparency = if spray.isOn then 0.35 else 1
		end
	end
	for player, carry in carries do
		local root = player.Character and player.Character:FindFirstChild("HumanoidRootPart") :: BasePart?
		if root and carry.stick.Parent then carryOn(player, carry, root, now) else carries[player] = nil end
	end
end)
Players.PlayerRemoving:Connect(function(player: Player)
	carries[player] = nil
end)

Footwork.start()
