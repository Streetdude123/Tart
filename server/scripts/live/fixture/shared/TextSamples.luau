--!strict

-- The same four sizes on the HUD, which single pictures show, and on a board, which contact sheets show.

local SIZES = { 10, 14, 18, 24 }

return function(parent: Instance, left: number, top: number)
	for index, size in SIZES do
		local label = Instance.new("TextLabel")
		label.Name = `Text{size}`
		label.Size = UDim2.fromOffset(560, 32)
		label.Position = UDim2.fromOffset(left, top + (index - 1) * 36)
		label.BackgroundColor3 = Color3.fromRGB(20, 22, 28)
		label.BorderSizePixel = 0
		label.TextColor3 = Color3.new(1, 1, 1)
		label.TextXAlignment = Enum.TextXAlignment.Left
		label.Font = Enum.Font.GothamMedium
		label.TextSize = size
		label.Text = `{size} px: Burrito 8 of 12, table 6B, $13.80 due`
		label.Parent = parent
	end
end
