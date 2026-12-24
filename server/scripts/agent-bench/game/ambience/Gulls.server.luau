--!strict

-- Keeps every gull clear of every other gull in its flock, for each flock over the harbor.
local RunService = game:GetService("RunService")

type Gull = { x: number, y: number, z: number }

local flocks: { { Gull } } = {}
for flock = 1, 3 do
	flocks[flock] = {}
	for gull = 1, 4 do
		table.insert(flocks[flock], { x = gull * 3, y = 40 + flock, z = flock * 5 })
	end
end

local function steer()
	for _, flock in flocks do
		for _, gull in flock do
			for _, other in flock do
				if other == gull then continue end
				local apart = math.sqrt((gull.x - other.x) ^ 2 + (gull.y - other.y) ^ 2 + (gull.z - other.z) ^ 2)
				if apart < 1 then gull.y += 1 end
			end
		end
	end
end

local function flap()
	for _, flock in flocks do
		for index, gull in flock do
			gull.x += math.cos(os.clock() + index) * 0.02
		end
	end
end

RunService.Heartbeat:Connect(function()
	steer()
	flap()
end)
