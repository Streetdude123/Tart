--!strict

local Roblox: any = require("@lune/roblox")
local loadPlugin = require("./loadPlugin")

local Instance = Roblox.Instance

local Spec = {}

-- What Studio's reflection says of a class, and what was set on an instance, as neither is in Lune.
local PROPERTIES = {
	Part = { { Name = "Anchored" }, { Name = "Position" }, { Name = "Color" }, { Name = "shape" }, { Name = "TopSurface" }, { Name = "Elasticity", Display = { DeprecationMessage = "gone" } }, { Name = "Mass" } },
	Decal = { { Name = "Texture" }, { Name = "ColorMap" }, { Name = "Name" } },
}
local modified: { [any]: { [string]: boolean } } = {}
Roblox.implementMethod("Instance", "IsPropertyModified", function(self: any, name: string): boolean
	if name == "Mass" then error("can't be read") end
	return modified[self] ~= nil and modified[self][name] == true
end)
Roblox.implementMethod("ReflectionService", "GetPropertiesOfClass", function(_: any, class: string): any return PROPERTIES[class] or {} end)

local function load(place: any): (...any) -> string
	local globals = { game = place, typeof = Roblox.typeof or typeof }
	return loadPlugin("Lib/Tree", { modules = { Query = loadPlugin("Lib/Query", { globals = globals }) }, globals = globals })
end

local function make(class: string, name: string, parent: any, properties: { [string]: any }?): any
	local instance: any = Instance.new(class)
	instance.Name = name
	modified[instance] = {}
	for key, value in properties or {} do
		instance[key] = value
		modified[instance][key] = true
	end
	instance.Parent = parent
	return instance
end

local function expect(actual: string, expected: string)
	assert(actual == expected, `expected:\n{expected}\ngot:\n{actual}`)
end

Spec["Tree says of each instance what it is, where it is and what was set on it, each thing once"] = function()
	local place: any = Instance.new("DataModel")
	local harbor = make("Folder", "Harbor", place:GetService("Workspace"))
	local dock = make("Part", "Dock", harbor, { Position = Roblox.Vector3.new(1, 2.5, 0), Size = Roblox.Vector3.new(4, 1, 0.1), Anchored = true, Color = Roblox.Color3.new(1, 0, 0) })
	dock:SetAttribute("Price", 5)
	dock:AddTag("Solid")
	make("Decal", "Decal", dock, { Texture = "rbxassetid://5" })
	make("ModuleScript", "Tides", harbor).Source = "local a = 1\nreturn a\n"
	for _ = 1, 3 do
		make("Folder", "Empty", harbor)
	end
	local Tree = load(place)
	local text = Tree(harbor)
	expect(text, "Harbor (Folder)\n Dock (Part) at 1,2.5,0 size 4,1,0.1 Anchored=true Color=#FF0000 @Price=5 #Solid\n  Decal Texture=\"rbxassetid://5\"\n Tides (ModuleScript) 2 lines\n Empty (Folder) x3")
	assert(string.find(Tree(), `Workspace\n Harbor`, 1, true), "the place isn't what it lists without a root")
	expect(Tree({ dock, harbor.Tides }), `{string.gsub(string.split(text, "\n")[2], "^ ", "")}\n Decal Texture="rbxassetid://5"\nTides (ModuleScript) 2 lines`)
	assert(not pcall(Tree, "Harbor"), "a path isn't an Instance")
end

Spec["Tree goes as deep as is short enough to read, and says how much it left out"] = function()
	local place: any = Instance.new("DataModel")
	local city = make("Folder", "City", place:GetService("Workspace"))
	for house = 1, 30 do
		local folder = make("Folder", `House{house}`, city)
		for room = 1, 10 do
			make("Folder", `Room{room}`, folder)
		end
	end
	local Tree = load(place)
	local lines = string.split(Tree(city), "\n")
	assert(#lines == 32 and lines[2] == " House1 (Folder) +10 inside", lines[2])
	assert(string.find(lines[32], "^%-%- 300 more not listed"), lines[32])
	assert(#string.split(Tree(city, 2), "\n") == 331, "a depth that was asked for is given")

	local crowd = make("Folder", "Crowd", place:GetService("Workspace"))
	for index = 1, 2000 do
		make("Folder", `Person{index}`, crowd)
	end
	local text = Tree(crowd)
	local listed = #string.split(text, "\n") - 2
	assert(#text < 10_000 and listed > 200, `{#text} characters`)
	assert(string.find(text, `{2000 - listed} more not listed`, 1, true), string.sub(text, -100))
end

return Spec
