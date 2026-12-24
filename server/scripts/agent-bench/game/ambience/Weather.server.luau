--!strict

-- Rolls the fog in and out with a few layers of noise.
local RunService = game:GetService("RunService")

local LAYERS = 1500

local function gust(now: number): number
	local strength = 0
	for layer = 1, LAYERS do
		strength += math.noise(now * 0.05, layer * 0.37) / layer
	end
	return strength
end

RunService.Heartbeat:Connect(function()
	workspace:SetAttribute("Wind", gust(os.clock()))
end)
