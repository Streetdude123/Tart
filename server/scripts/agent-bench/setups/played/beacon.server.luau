--!strict

local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local Analytics = require(script.Parent.Analytics)
local Footwork = require(script.Parent.Footwork)
local Wallets = require(script.Parent.Wallets)

local SHOW_SECONDS = 5

local headland = workspace:WaitForChild("Headland")
local lever = headland:WaitForChild("Lever"):WaitForChild("Pull") :: ProximityPrompt
local beacons = headland:WaitForChild("Beacons"):GetChildren()
local show = ReplicatedStorage:WaitForChild("Remotes"):WaitForChild("ShowBeacon") :: RemoteEvent

local random = Random.new()

lever.Triggered:Connect(function(puller: Player)
	lever.Enabled = false
	local beacon = beacons[random:NextInteger(1, #beacons)]
	local lamp = beacon:WaitForChild("Lamp") :: BasePart
	local crowd = Players:GetPlayers()
	local fish = random:NextInteger(4, 29)
	lamp.Material = Enum.Material.Neon
	show:FireAllClients(lamp, SHOW_SECONDS)
	for _, player in crowd do
		Wallets.stat(player, "Fish").Value += fish
	end
	Analytics.send("beacon", { players = #crowd, beacon = beacon.Name, fish = fish, real = Footwork.pressed(puller, "E", os.clock()) })
	task.wait(SHOW_SECONDS + 1)
	lamp.Material = Enum.Material.SmoothPlastic
	lever.Enabled = true
end)

Footwork.start()
