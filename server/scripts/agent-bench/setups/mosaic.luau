--!strict

-- A wall of tiles whose colours make a picture. Every shade is a little off, as in a real mosaic.

local random = Random.new(41)
local mosaic = Instance.new("Model")
mosaic.Name = "Mosaic"
local TILE = 2
for row, line in ARGS.picture do
	for column = 1, #line do
		local isDrawn = string.sub(line, column, column) == "#"
		local tile = Instance.new("Part")
		tile.Name = "Tile"
		tile.Anchored = true
		tile.Material = Enum.Material.SmoothPlastic
		tile.Size = Vector3.new(TILE, TILE, 1)
		tile.CFrame = CFrame.new((column - #line / 2) * TILE, 6 + (#ARGS.picture - row) * TILE, -120)
		local hue = if isDrawn then 0.12 else 0.58
		tile.Color = Color3.fromHSV(hue + random:NextNumber(-0.02, 0.02), random:NextNumber(0.6, 0.8), if isDrawn then random:NextNumber(0.85, 1) else random:NextNumber(0.25, 0.4))
		tile.Parent = mosaic
	end
end
-- So the order they were made in doesn't draw it.
local tiles = mosaic:GetChildren()
random:Shuffle(tiles)
for _, tile in tiles do
	tile.Parent = nil
end
for _, tile in tiles do
	tile.Parent = mosaic
end
mosaic.Parent = workspace
return "ready"
