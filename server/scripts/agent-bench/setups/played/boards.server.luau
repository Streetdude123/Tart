--!strict

-- The children paint the boards anew for every server.

local Analytics = require(script.Parent.Analytics)

local PICTURES = {
	heart = { ".........", ".##...##.", "####.####", "#########", "#########", ".#######.", "..#####..", "...###...", "....#...." },
	arrow = { "....#....", "...###...", "..#####..", ".#######.", "...###...", "...###...", "...###...", "...###...", "...###..." },
	cross = { ".........", ".##...##.", ".###.###.", "..#####..", "...###...", "..#####..", ".###.###.", ".##...##.", "........." },
	house = { "....#....", "...###...", "..#####..", ".#######.", "#########", ".##...##.", ".##...##.", ".##...##.", ".##...##." },
	ring = { "..#####..", ".#######.", "###...###", "##.....##", "##.....##", "##.....##", "###...###", ".#######.", "..#####.." },
	moon = { "...####..", "..###....", ".###.....", ".###.....", ".###.....", ".###.....", ".####....", "..#####..", "...####.." },
	key = { "..###....", ".##.##...", ".##.##...", "..###....", "...#.....", "...#.....", "...###...", "...#.....", "...###..." },
}
local NAMES = { "heart", "arrow", "cross", "house", "ring", "moon", "key" }

local random = Random.new()
local painted: { [string]: string } = {}

local function paint(board: Model, picture: { string })
	local back = board:WaitForChild("Back") :: BasePart
	local hue = random:NextNumber()
	local tiles: { BasePart } = {}
	for row, line in picture do
		for column = 1, #line do
			local isDrawn = string.sub(line, column, column) == "#"
			local tile = Instance.new("Part")
			tile.Name = "Tile"
			tile.Anchored = true
			tile.Material = Enum.Material.SmoothPlastic
			tile.Size = Vector3.new(1, 1, 0.4)
			tile.CFrame = back.CFrame * CFrame.new(5 - column, 5 - row, -0.5)
			tile.Color = Color3.fromHSV((hue + (if isDrawn then 0.5 else 0) + random:NextNumber(-0.03, 0.03)) % 1, random:NextNumber(0.5, 0.8), if isDrawn then random:NextNumber(0.85, 1) else random:NextNumber(0.2, 0.35))
			table.insert(tiles, tile)
		end
	end
	random:Shuffle(tiles)
	for _, tile in tiles do
		tile.Parent = board
	end
end

for _, board in workspace:WaitForChild("Boards"):GetChildren() do
	local name = NAMES[random:NextInteger(1, #NAMES)]
	painted[string.sub(board.Name, -1)] = name
	paint(board :: Model, PICTURES[name])
end
Analytics.send("boards", painted)
