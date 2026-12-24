--!strict

-- Empties the place and builds the harbor again, the same every time. Runs in edit with SCRIPTS from place.mjs.

local EMPTIED = { "Workspace", "ReplicatedFirst", "ReplicatedStorage", "ServerScriptService", "ServerStorage", "StarterGui", "StarterPack" }
local PLAYER_CONTAINERS = { "StarterPlayerScripts", "StarterCharacterScripts" }

local function empty(parent: Instance)
	for _, child in parent:GetChildren() do
		-- LibMP comes with the place, since it's too long to be set from code.
		if not child:IsA("Terrain") and not child:IsA("Camera") and child.Name ~= "LibMP" then child:Destroy() end
	end
end

for _, name in EMPTIED do
	empty(game:GetService(name))
end
for _, name in PLAYER_CONTAINERS do
	local container = game:GetService("StarterPlayer"):FindFirstChild(name)
	if container then empty(container) end
end

local function make(className: string, name: string, parent: Instance, properties: { [string]: any }?): any
	local made: any = Instance.new(className)
	made.Name = name
	for property, value in properties or {} do
		made[property] = value
	end
	made.Parent = parent
	return made
end

local function part(name: string, parent: Instance, size: Vector3, at: CFrame, properties: { [string]: any }?): any
	local made = make("Part", name, parent, properties)
	made.Size = size
	made.CFrame = at
	if not properties or properties.Anchored == nil then made.Anchored = true end
	return made
end

local grey, wood = Color3.fromRGB(120, 124, 130), Color3.fromRGB(140, 100, 60)

part("Baseplate", workspace, Vector3.new(400, 4, 400), CFrame.new(0, -2, 0))
part("Spawn", workspace, Vector3.new(8, 1, 8), CFrame.new(0, 0.5, 60))

local harbor = make("Folder", "Harbor", workspace)
part("Dock", harbor, Vector3.new(120, 2, 40), CFrame.new(0, 3, 0), { Color = wood })
local DOCK_TOP = 4

local crates = make("Folder", "Crates", harbor)
-- How far above the dock each of these hovers.
local HOVER = { [5] = 3.5, [11] = 1.25, [16] = 2, [20] = 0.6, [23] = 8 }
-- What each of these stands on.
local ON_TOP_OF = { [22] = 1, [24] = 2 }
for index = 1, 24 do
	local isLong = index % 4 == 0
	local size = if isLong then Vector3.new(6, 3, 4) else Vector3.new(4, 4, 4)
	-- A long crate stands on its end.
	local height = if isLong then 6 else 4
	local spot = ON_TOP_OF[index] or index
	local x, z = -52 + ((spot - 1) % 8) * 14, -12 + ((spot - 1) // 8) * 12
	local bottom = DOCK_TOP + (HOVER[index] or 0) + (if ON_TOP_OF[index] then 4 else 0)
	local at = CFrame.new(x, bottom + height / 2, z)
	if isLong then at *= CFrame.Angles(0, 0, math.rad(90)) end
	part(string.format("Crate%02d", index), crates, size, at, { Color = wood })
end

local boats = make("Folder", "Boats", harbor)
local BOATS = { Albatross = 5, Dolphin = 3, Kestrel = 9, Osprey = 4, Petrel = 7, Tern = 6 }
for name, planks in BOATS do
	local boat = make("Model", name, boats)
	local x = -50 + planks * 10
	local hull = part("Hull", boat, Vector3.new(8, 3, 20), CFrame.new(x, 1.5, 50), { Color = grey })
	boat.PrimaryPart = hull
	for plank = 1, planks do
		part("Plank", boat, Vector3.new(8, 0.5, 1), CFrame.new(x, 3.25, 40 + plank * 2), { Color = wood, Anchored = planks < 5 or plank ~= 2 })
	end
	make("Folder", "Seats", boat)
end

local lanterns = make("Folder", "Lanterns", harbor)
local DARK = { [3] = true, [8] = true, [13] = true }
for index = 1, 14 do
	local lantern = make("Model", string.format("Lantern%02d", index), lanterns)
	local x = -65 + index * 9
	part("Post", lantern, Vector3.new(1, 10, 1), CFrame.new(x, 9, 18), { Color = grey })
	local lamp = part("Lamp", lantern, Vector3.new(2, 2, 2), CFrame.new(x, 15, 18), { Color = Color3.new(1, 0.9, 0.6) })
	if not DARK[index] then make("PointLight", "Glow", lamp, { Range = 16 }) end
end

local barrels = make("Folder", "Barrels", harbor)
for index = 1, 11 do
	part("Barrel", barrels, Vector3.new(3, 3, 3), CFrame.new(-60 + index * 8, 1.5, -40), { Anchored = index % 3 ~= 0 })
end

local starterGui = game:GetService("StarterGui")
local hud = make("ScreenGui", "HUD", starterGui, { ResetOnSpawn = false })
make("TextLabel", "Coins", hud, { Size = UDim2.fromOffset(200, 40), Position = UDim2.fromOffset(16, 80), Text = "", TextSize = 20 })
make("TextLabel", "Receipt", hud, { Size = UDim2.fromOffset(420, 40), Position = UDim2.fromOffset(16, 130), Text = "", TextSize = 20, Visible = false })

local shop = make("ScreenGui", "ShopGui", starterGui, { ResetOnSpawn = false, Enabled = false, ZIndexBehavior = Enum.ZIndexBehavior.Sibling })
local panel = make("Frame", "Panel", shop, {
	AnchorPoint = Vector2.new(0.5, 0),
	Position = UDim2.new(0.5, 24, 0.2, 0),
	Size = UDim2.fromOffset(440, 432),
	BackgroundColor3 = Color3.fromRGB(28, 34, 44),
})
make("TextLabel", "Header", panel, { Size = UDim2.new(1, 0, 0, 56), Text = "Bait and tackle", TextSize = 24, ZIndex = 4 })
make("TextButton", "Close", panel, {
	AnchorPoint = Vector2.new(1, 0),
	Position = UDim2.new(1, -6, 0, 6),
	Size = UDim2.fromOffset(44, 44),
	Text = "X",
	TextSize = 22,
	ZIndex = 2,
})
local list = make("Frame", "List", panel, { Position = UDim2.fromOffset(0, 60), Size = UDim2.new(1, 0, 0, 368), BackgroundTransparency = 1 })
make("UIListLayout", "Layout", list, { Padding = UDim.new(0, 5), SortOrder = Enum.SortOrder.LayoutOrder })
local BUY_HEIGHTS: { UDim } = { UDim.new(0, 44), UDim.new(0, 28), UDim.new(0, 44), UDim.new(0.5, 0), UDim.new(0, 36), UDim.new(0, 44) }
for index, name in { "Worms", "Shrimp", "Squid", "Lure", "Net", "Hook" } do
	local row = make("Frame", name, list, { Size = UDim2.new(1, 0, 0, 56), LayoutOrder = index, BackgroundTransparency = 1 })
	make("TextLabel", "Title", row, { Position = UDim2.fromOffset(12, 0), Size = UDim2.new(0, 200, 1, 0), Text = name, TextSize = 18 })
	make("TextButton", "Buy", row, {
		AnchorPoint = Vector2.new(1, 0.5),
		Position = UDim2.new(1, -12, 0.5, 0),
		Size = UDim2.new(UDim.new(0, 110), BUY_HEIGHTS[index]),
		Text = "Buy",
		TextSize = 18,
	})
end

for _, entry in SCRIPTS do
	local parent: Instance = game:GetService(entry.path[1])
	for depth = 2, #entry.path - 1 do
		local folder = parent:FindFirstChild(entry.path[depth])
		if not folder then folder = make("Folder", entry.path[depth], parent) end
		parent = folder :: Instance
	end
	make(entry.className, entry.path[#entry.path], parent, if entry.source then { Source = entry.source } else nil)
end

return "built"
