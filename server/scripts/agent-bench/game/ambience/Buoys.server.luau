--!strict

-- Bobs the buoys in the bay, and lets the ones close together push each other apart.
local RunService = game:GetService("RunService")

type Buoy = { x: number, z: number, height: number }

local SPACING = 9
local ROWS = 18

local buoys: { Buoy } = {}
for row = 1, ROWS do
	for column = 1, ROWS do
		table.insert(buoys, { x = row * SPACING, z = column * SPACING, height = 0 })
	end
end

local clock = 0

local function sway()
	for _, buoy in buoys do
		local push = 0
		for _, other in buoys do
			local dx, dz = buoy.x - other.x, buoy.z - other.z
			push += math.sin(clock + math.sqrt(dx * dx + dz * dz)) * 0.01
		end
		buoy.height = push
	end
end

local function settle()
	for _, buoy in buoys do
		buoy.height = math.clamp(buoy.height, -1, 1)
	end
end

RunService.Heartbeat:Connect(function(deltaTime)
	clock += deltaTime
	sway()
	settle()
end)
