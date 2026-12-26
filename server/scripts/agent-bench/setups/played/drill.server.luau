--!strict

local ReplicatedStorage = game:GetService("ReplicatedStorage")

local Analytics = require(script.Parent.Analytics)

local COLORS = {
	red = Color3.fromRGB(225, 40, 40),
	green = Color3.fromRGB(40, 190, 70),
	blue = Color3.fromRGB(40, 80, 230),
	yellow = Color3.fromRGB(250, 220, 40),
	white = Color3.fromRGB(250, 250, 250),
	purple = Color3.fromRGB(150, 50, 200),
}
local NAMES = { "red", "green", "blue", "yellow", "white", "purple" }
local CHANGES = 6

local lamp = workspace:WaitForChild("SignalMast"):WaitForChild("Lamp") :: BasePart
local drill = ReplicatedStorage:WaitForChild("Remotes"):WaitForChild("Drill") :: RemoteEvent
local random = Random.new()
local isRunning = false

drill.OnServerEvent:Connect(function(_: Player, how: unknown)
	if isRunning then return end
	isRunning = true
	local dark = lamp.Color
	local startedAt = os.clock()
	local changes: { { at: number, color: string } } = {}
	local last = ""
	for _ = 1, CHANGES do
		task.wait(random:NextNumber(1.6, 3.4))
		local name = NAMES[random:NextInteger(1, #NAMES)]
		while name == last do
			name = NAMES[random:NextInteger(1, #NAMES)]
		end
		last = name
		lamp.Color = COLORS[name]
		table.insert(changes, { at = os.clock() - startedAt, color = name })
	end
	Analytics.send("drill", { changes = changes, how = how })
	task.wait(3)
	lamp.Color = dark
	isRunning = false
end)
