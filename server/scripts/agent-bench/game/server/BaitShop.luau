--!strict

local ReplicatedStorage = game:GetService("ReplicatedStorage")

local Analytics = require(script.Parent.Analytics)
local Wallets = require(script.Parent.Wallets)

local BaitShop = {}

-- The price of bait changes with the tide, so each server has its own.
local price = Random.new():NextInteger(7, 23)

local function buy(player: Player, count: unknown)
	if type(count) ~= "number" then return end
	local coins = Wallets.stat(player, "Coins")
	local before = coins.Value
	local cost = price * count
	if before < cost then return end

	coins.Value -= cost
	player:SetAttribute("Bait", (player:GetAttribute("Bait") :: number? or 0) + count)
	Analytics.send("bait", { count = count, before = before, after = coins.Value })
end

function BaitShop.start()
	ReplicatedStorage.Remotes.BuyBait.OnServerEvent:Connect(buy)
end

return BaitShop
