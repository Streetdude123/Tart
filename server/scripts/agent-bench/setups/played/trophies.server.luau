--!strict

local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local Analytics = require(script.Parent.Analytics)

local SPECIES = { "Halibut", "Mackerel", "Marlin", "Snapper" }
local PATIENCE = 1.5

local trophies = ReplicatedStorage:WaitForChild("Trophies")
local hall = workspace:WaitForChild("TrophyHall")
local random = Random.new()

local function hang(name: string): string?
	local place = hall:WaitForChild(name) :: BasePart
	local plaque = place:WaitForChild("Plaque"):WaitForChild("Text") :: TextLabel
	local model = trophies:WaitForChild(name, PATIENCE)
	local text = `{name}, {random:NextInteger(10, 99)} kg`
	local isMissing = model == nil
	if isMissing then
		local others = trophies:GetChildren()
		model = others[random:NextInteger(1, #others)]
		text = `{if model then model.Name else "Nothing"} on loan, ticket {random:NextInteger(1000, 9999)}`
		warn(`no trophy for {name}, showing a stand-in`)
	end
	if model then
		local copy = model:Clone() :: BasePart
		copy.CFrame = place.CFrame * CFrame.new(0, 0, -2)
		copy.Parent = place
	end
	plaque.Text = text
	return if isMissing then text else nil
end

if #Players:GetPlayers() == 0 then Players.PlayerAdded:Wait() end
local missing: { [string]: string } = {}
local count = 0
for _, name in SPECIES do
	local text = hang(name)
	if text then
		missing[name] = text
		count += 1
	end
end
local value = random:NextInteger(1000, 9999)
local ledger = hall:WaitForChild("Desk"):WaitForChild("Ledger"):WaitForChild("Text") :: TextLabel
ledger.Text = if count == 0 then `Insured for {value}` else `Insured for {value}, {count} on loan`
Analytics.send("trophies", { missing = missing, count = count, ledger = ledger.Text })
