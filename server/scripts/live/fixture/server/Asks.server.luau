--!strict

local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local ask = ReplicatedStorage.Remotes.Ask

local round = 0
while true do
	task.wait(0.5)
	round += 1
	for _, player in Players:GetPlayers() do
		task.spawn(pcall, ask.InvokeClient, ask, player, round)
	end
end
