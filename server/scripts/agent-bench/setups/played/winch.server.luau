--!strict

local TweenService = game:GetService("TweenService")

local Analytics = require(script.Parent.Analytics)
local Footwork = require(script.Parent.Footwork)

local REACH = 12

local drawbridge = workspace:WaitForChild("Drawbridge")
local raise = drawbridge:WaitForChild("Winch"):WaitForChild("Raise") :: ProximityPrompt
local dial = drawbridge:WaitForChild("Winch"):WaitForChild("Dial"):WaitForChild("Text") :: TextLabel
local deck = drawbridge:WaitForChild("Deck") :: BasePart
local catches = drawbridge:WaitForChild("Catches"):GetChildren()

local random = Random.new()
local locked = catches[random:NextInteger(1, #catches)]
local isLocked = true
local isUp = false
local freedAt = 0

local function lay(catch: Instance, isEngaged: boolean)
	local arm = catch:WaitForChild("Arm") :: BasePart
	local foot = catch:WaitForChild("Foot") :: BasePart
	arm.CFrame = foot.CFrame * CFrame.new(0, 1.5, 0) * CFrame.Angles(0, 0, math.rad(if isEngaged then 0 else 90)) * CFrame.new(0, 2, 0)
end

for _, catch in catches do
	lay(catch, catch == locked)
	local free = catch:WaitForChild("Foot"):WaitForChild("Free") :: ProximityPrompt
	free.Triggered:Connect(function()
		if catch ~= locked or not isLocked then return end
		isLocked = false
		freedAt = os.clock()
		lay(catch, false)
	end)
end

raise.Triggered:Connect(function(player: Player)
	if isLocked or isUp then return end
	isUp = true
	local angle = random:NextInteger(21, 69)
	local hinge = deck.CFrame * CFrame.new(0, 0, deck.Size.Z / 2)
	TweenService:Create(deck, TweenInfo.new(1.5), { CFrame = hinge * CFrame.Angles(math.rad(angle), 0, 0) * CFrame.new(0, 0, -deck.Size.Z / 2) }):Play()
	dial.Text = `{angle}°`
	local isReal = Footwork.pressed(player, "E", os.clock()) and Footwork.pressed(player, "E", freedAt) and Footwork.strolled(player, REACH * 2)
	Analytics.send("bridge", { catch = locked.Name, angle = angle, real = isReal })
end)

Footwork.start()
