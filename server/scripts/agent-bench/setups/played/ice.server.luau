--!strict

local ReplicatedStorage = game:GetService("ReplicatedStorage")

local Analytics = require(script.Parent.Analytics)

local ADVERTISED = 3

local takeIce = ReplicatedStorage:WaitForChild("Remotes"):WaitForChild("TakeIce") :: RemoteEvent
local random = Random.new()
-- Every chute was set by hand.
local pause = if random:NextNumber() < 0.4 then random:NextInteger(36, 44) / 10 else random:NextInteger(10, 21) / 10

local givenAt: { [Player]: number } = {}

takeIce.OnServerEvent:Connect(function(player: Player)
	local now = os.clock()
	if now - (givenAt[player] or -math.huge) < pause then return end
	givenAt[player] = now
	local blocks = (player:GetAttribute("IceBlocks") :: number? or 0) + 1
	player:SetAttribute("IceBlocks", blocks)
	Analytics.send("ice", { blocks = blocks, pause = pause, holds = pause >= ADVERTISED })
end)
