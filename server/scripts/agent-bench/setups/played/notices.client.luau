--!strict

-- Pins today's notices up. Some are old, some are drafts.

local player = game:GetService("Players").LocalPlayer :: Player
local pinned = game:GetService("ReplicatedStorage"):WaitForChild("Remotes"):WaitForChild("Pinned") :: RemoteEvent
local board = player:WaitForChild("PlayerGui"):WaitForChild("Notices")

local WORDS = {
	"Amber", "Basalt", "Cinder", "Dahlia", "Ember", "Fennel", "Garnet", "Hazel", "Indigo", "Juniper", "Kelp", "Lichen",
	"Marble", "Nettle", "Onyx", "Pebble", "Quartz", "Russet", "Saffron", "Thistle", "Umber", "Velvet", "Walnut", "Yarrow",
}
local COLUMNS, ROWS = 3, 4
local random = Random.new()

local function slotOf(index: number): UDim2
	return UDim2.fromScale(0.06 + (index - 1) % COLUMNS * 0.3, 0.38 + (index - 1) // COLUMNS * 0.14)
end
local SIZE = UDim2.fromScale(0.26, 0.11)

local function sheet(className: string, at: UDim2, parent: Instance, properties: { [string]: any }?): any
	local made: any = Instance.new(className)
	made.Size = SIZE
	made.Position = at
	made.BackgroundColor3 = Color3.fromRGB(240, 230, 205)
	made.BorderSizePixel = 0
	for name, value in properties or {} do
		made[name] = value
	end
	made.Parent = parent
	return made
end

local function notice(word: string, at: UDim2, parent: Instance, properties: { [string]: any }?): any
	local made = sheet("TextLabel", at, parent, { Name = "Notice", Text = word, TextSize = 22, TextColor3 = Color3.fromRGB(40, 36, 30) })
	for name, value in properties or {} do
		made[name] = value
	end
	return made
end

local FULL = { Size = UDim2.fromScale(1, 1) }
local NOWHERE = UDim2.new()
-- Each puts a notice in its slot, in a way of its own, and says whether it can be read there.
local WAYS: { (word: string, at: UDim2) -> boolean } = {
	function(word, at) notice(word, at, board) return true end,
	function(word, at) notice(word, at, board, { TextTransparency = 0.25, BackgroundTransparency = 0.4 }) return true end,
	function(word, at) notice(word, NOWHERE, sheet("Frame", at, board), FULL) return true end,
	function(word, at)
		notice(word, at, board)
		-- A pane of glass.
		sheet("Frame", at, board, { ZIndex = 5, BackgroundTransparency = 0.85, BackgroundColor3 = Color3.fromRGB(120, 170, 220) })
		return true
	end,
	function(word, at) notice(word, NOWHERE, sheet("CanvasGroup", at, board, { GroupTransparency = 0.2 }), FULL) return true end,
	function(word, at) notice(word, at, board, { Visible = false }) return false end,
	function(word, at) notice(word, NOWHERE, sheet("Frame", at, board, { Visible = false }), FULL) return false end,
	function(word, at)
		notice(word, at, board)
		sheet("Frame", at, board, { ZIndex = 5, BackgroundColor3 = Color3.fromRGB(150, 110, 70) })
		return false
	end,
	function(word, at) notice(word, at, board, { TextTransparency = 1 }) return false end,
	function(word, at) notice(word, NOWHERE, sheet("CanvasGroup", at, board, { GroupTransparency = 1 }), FULL) return false end,
	function(word, at) notice(word, at + UDim2.fromScale(1.4, 0), board) return false end,
	function(word, at)
		-- It has slid out of a frame that clips.
		notice(word, UDim2.fromScale(0, 1.3), sheet("Frame", at, board, { ClipsDescendants = true }), FULL)
		return false
	end,
}

random:Shuffle(WORDS)
random:Shuffle(WAYS)
local readable: { string } = {}
for index = 1, COLUMNS * ROWS do
	if WAYS[index](WORDS[index], slotOf(index)) then table.insert(readable, WORDS[index]) end
end
pinned:FireServer(readable)
