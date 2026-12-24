local RunService = game:GetService("RunService")
local Players = game:GetService("Players")
local player = Players.LocalPlayer
local names = {}
for _, each in Players:GetPlayers() do
	table.insert(names, each.Name)
end
table.sort(names)
return {
	name = game.Name,
	server = RunService:IsServer(),
	client = RunService:IsClient(),
	player = if player then player.Name else nil,
	players = names,
}
