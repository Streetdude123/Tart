--!strict

local Players = game:GetService("Players")

local Wallets = {}

local random = Random.new()

local function addStat(parent: Instance, name: string, value: number)
	local stat = Instance.new("IntValue")
	stat.Name = name
	stat.Value = value
	stat.Parent = parent
end

local function open(player: Player)
	local leaderstats = Instance.new("Folder")
	leaderstats.Name = "leaderstats"
	addStat(leaderstats, "Coins", random:NextInteger(400, 1900))
	addStat(leaderstats, "Fish", random:NextInteger(20, 90))
	leaderstats.Parent = player
end

function Wallets.stat(player: Player, name: string): IntValue
	return player:WaitForChild("leaderstats"):WaitForChild(name) :: IntValue
end

function Wallets.start()
	Players.PlayerAdded:Connect(open)
	for _, player in Players:GetPlayers() do
		if not player:FindFirstChild("leaderstats") then open(player) end
	end
end

return Wallets
