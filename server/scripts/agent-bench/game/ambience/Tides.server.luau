--!strict

-- Checks the tide table a few times a second.
local TABLE_SIZE = 4000

local heights: { number } = {}
for index = 1, TABLE_SIZE do
	heights[index] = math.sin(index / 60)
end

local function highest(): number
	local best = -math.huge
	for _, height in heights do
		best = math.max(best, height)
	end
	return best
end

while true do
	workspace:SetAttribute("HighTide", highest())
	task.wait(0.25)
end
