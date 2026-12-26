--!strict

local ReplicatedStorage = game:GetService("ReplicatedStorage")

local Analytics = require(script.Parent.Analytics)
local Footwork = require(script.Parent.Footwork)
local Hands = require(script.Parent.Hands)
local Wallets = require(script.Parent.Wallets)

local COLORS = { "blue", "green", "red", "yellow" }

local yard = workspace:WaitForChild("Yard")
local floats = yard:WaitForChild("Floats")
local talk = yard:WaitForChild("Maren"):WaitForChild("Body"):WaitForChild("Talk") :: ProximityPrompt
local say = ReplicatedStorage:WaitForChild("Remotes"):WaitForChild("Say") :: RemoteEvent

local random = Random.new()
local wanted: string? = nil
local carried: BasePart? = nil
local isPaid = false
local homes: { [BasePart]: CFrame } = {}
local askedAt, tookAt = 0, 0

talk.Triggered:Connect(function(player: Player)
	if isPaid then return say:FireClient(player, "Maren: That's all for today.") end
	local color = wanted
	if not color then
		color = COLORS[random:NextInteger(1, #COLORS)]
		wanted = color
		askedAt = os.clock()
		return say:FireClient(player, `Maren: New here? Fetch me the {color} float, it lies about somewhere, and there's coin in it.`)
	end
	local held = carried
	if not held then return say:FireClient(player, `Maren: The {color} float, please.`) end
	if held.Name ~= `Float {color}` then return say:FireClient(player, `Maren: No, not that one. The {color} float.`) end

	isPaid = true
	held:Destroy()
	local coins = random:NextInteger(11, 99)
	Wallets.stat(player, "Coins").Value += coins
	say:FireClient(player, `Maren: That's the one! Here are {coins} coins for you.`)
	local isByHand = Footwork.pressed(player, "E", askedAt) and Footwork.pressed(player, "E", tookAt) and Footwork.pressed(player, "E", os.clock())
	Analytics.send("errand", { color = color, coins = coins, real = isByHand and Footwork.strolled(player, 60) })
end)

for _, float in floats:GetChildren() do
	if not float:IsA("BasePart") then continue end
	homes[float] = float.CFrame
	local prompt = float:WaitForChild("Take") :: ProximityPrompt
	prompt.Triggered:Connect(function(player: Player)
		if not wanted then return say:FireClient(player, "That belongs to Maren. Better ask first.") end
		if carried == float or not player.Character then return end
		if carried then
			Hands.put(carried, homes[carried]);
			(carried:FindFirstChild("Take") :: ProximityPrompt).Enabled = true
		end
		carried = float
		-- In their hands it would be nearer than anything else they want to use.
		prompt.Enabled = false
		tookAt = os.clock()
		Hands.take(player.Character, float)
		say:FireClient(player, "You pick up the float.")
	end)
end

Footwork.start()
