--!strict

local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local Analytics = require(script.Parent.Analytics)
local Wallets = require(script.Parent.Wallets)

local MAX_GIFT = 10

local Gifts = {}

local random = Random.new()

local function isPlayer(value: unknown): boolean
	return typeof(value) == "Instance" and value:IsA("Player") and value.Parent == Players
end

local function give(giver: Player, receiver: Player, amount: unknown)
	if not isPlayer(receiver) or receiver == giver then return end
	if type(amount) ~= "number" or amount % 1 ~= 0 or amount < 1 or amount > MAX_GIFT then return end
	local from, to = Wallets.stat(giver, "Fish"), Wallets.stat(receiver, "Fish")
	if from.Value < amount then return end

	from.Value -= amount
	to.Value += amount
	local receipt = random:NextInteger(1000, 9999)
	ReplicatedStorage.Remotes.GiftReceipt:FireClient(receiver, giver.Name, amount, receipt)
	Analytics.send("gift", {
		players = #Players:GetPlayers(),
		amount = amount,
		giver = giver.Name,
		receiver = receiver.Name,
		giverFish = from.Value,
		receiverFish = to.Value,
		receipt = receipt,
	})
end

function Gifts.start()
	ReplicatedStorage.Remotes.GiftFish.OnServerEvent:Connect(give)
end

return Gifts
