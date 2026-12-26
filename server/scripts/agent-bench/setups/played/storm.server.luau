--!strict

local ReplicatedStorage = game:GetService("ReplicatedStorage")

local Analytics = require(script.Parent.Analytics)
local Config = require(ReplicatedStorage:WaitForChild("Shared"):WaitForChild("StormConfig"))

local LULL_SECONDS = 3
local STRONG = 6

local forecast = workspace:WaitForChild("StormMast"):WaitForChild("Board"):WaitForChild("Forecast"):WaitForChild("Text") :: TextLabel
local random = Random.new()

local function blow(): string
	local case = random:NextInteger(100, 999)
	if Config.ROPES < 1 then return `Storm called off, no ropes (case {case})` end
	if Config.WIND < STRONG then return `Calm night, all boats moored (case {case})` end
	local strain = Config.WIND / Config.ROPES
	local boat = Config.BOATS[random:NextInteger(1, #Config.BOATS)]
	return `{boat} broke loose and drifted {math.floor(random:NextNumber(20, 60) * strain)} studs (case {case})`
end

forecast.Text = "Storm coming..."
task.wait(LULL_SECONDS)
local text = blow()
forecast.Text = text
Analytics.send("storm", { wind = Config.WIND, ropes = Config.ROPES, text = text })
