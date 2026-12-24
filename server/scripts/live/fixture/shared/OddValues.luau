--!strict

-- The argument kinds a text copy would lose, the same on both sides so a probe can compare.

local COUNT = 5

return function(): (number, { [number]: any })
	local items: { number } = {}
	for index = 1, 500 do
		items[index] = index * 3
	end
	return COUNT, { buffer.fromstring("\0\1\255gizmo"), workspace:WaitForChild("Red"), nil, items, "end" }
end
