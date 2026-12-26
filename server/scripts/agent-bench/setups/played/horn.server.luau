--!strict

local RunService = game:GetService("RunService")

local Analytics = require(script.Parent.Analytics)
local Footwork = require(script.Parent.Footwork)

-- Air seeps out of a full boiler, too, but slowly.
local SEEPS_AFTER = 15
local ESCAPES_AFTER = 1

local station = workspace:WaitForChild("FogStation")
local sound = station:WaitForChild("Horn"):WaitForChild("Sound") :: ProximityPrompt
local pitch = station:WaitForChild("Horn"):WaitForChild("Plate"):WaitForChild("Text") :: TextLabel
local pump = station:WaitForChild("Pump"):WaitForChild("Stroke") :: ProximityPrompt
local gauge = station:WaitForChild("Pump"):WaitForChild("Gauge"):WaitForChild("Text") :: TextLabel
local wheel = station:WaitForChild("Valve") :: BasePart
local valve = wheel:WaitForChild("Turn") :: ProximityPrompt

local random = Random.new()
local needed = random:NextInteger(3, 6)
local pressure = 0
local isOpen = true
local changedAt = 0
local shutAt, pumpedAt = 0, 0
local isSounded = false

local function show()
	gauge.Text = if pressure == 0 then "no pressure" elseif pressure >= needed then "FULL" else `pressure {pressure}`
end
show()

pump.Triggered:Connect(function()
	pressure = if isOpen then 1 else math.min(needed, pressure + 1)
	changedAt = os.clock()
	pumpedAt = changedAt
	show()
end)
valve.Triggered:Connect(function()
	isOpen = not isOpen
	shutAt = os.clock()
	wheel.CFrame *= CFrame.Angles(math.rad(if isOpen then -90 else 90), 0, 0)
end)
RunService.Heartbeat:Connect(function()
	if pressure == 0 or os.clock() - changedAt < (if isOpen then ESCAPES_AFTER else SEEPS_AFTER) then return end
	pressure = if isOpen then 0 else pressure - 1
	changedAt = os.clock()
	show()
end)
sound.Triggered:Connect(function(player: Player)
	if pressure < needed or isSounded then return end
	isSounded = true
	local hertz = random:NextInteger(90, 240)
	pitch.Text = `{hertz} Hz`
	local isReal = Footwork.pressed(player, "E", shutAt) and Footwork.pressed(player, "E", pumpedAt) and Footwork.pressed(player, "G", os.clock())
	Analytics.send("horn", { strokes = needed, hertz = hertz, real = isReal and Footwork.strolled(player, 60) })
end)

Footwork.start()
