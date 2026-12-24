--!strict

local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local player = Players.LocalPlayer :: Player
local hud = player:WaitForChild("PlayerGui"):WaitForChild("HUD")
local receiptLabel = hud:WaitForChild("Receipt") :: TextLabel
local coinsLabel = hud:WaitForChild("Coins") :: TextLabel

local remotes = ReplicatedStorage:WaitForChild("Remotes")
local giftReceipt = remotes:WaitForChild("GiftReceipt") :: RemoteEvent

giftReceipt.OnClientEvent:Connect(function(giverName: string, amount: number, receipt: number)
	receiptLabel.Text = `Gift #{receipt}: {amount} fish from {giverName}`
	receiptLabel.Visible = true
end)

local coins = player:WaitForChild("leaderstats"):WaitForChild("Coins") :: IntValue
local function showCoins()
	coinsLabel.Text = `{coins.Value} coins`
end
coins.Changed:Connect(showCoins)
showCoins()
