--!strict

local roblox: any = require("@lune/roblox")
local loadPlugin = require("./loadPlugin")

local Spec: { [string]: () -> () } = {}

local function make(name: string, parent: any): any
	local folder = roblox.Instance.new("Folder")
	folder.Name = name
	folder.Parent = parent
	return folder
end

local function resolver(): (any, any)
	local place: any = roblox.Instance.new("DataModel")
	local game: any = setmetatable({
		GetService = function(_: any, name: string): any return place:GetService(name) end,
		FindFirstChild = function(_: any, name: string): any return place:FindFirstChild(name) end,
		GetFullName = function(): string return "game" end,
	}, { __index = {} })
	return loadPlugin("Path", { globals = { game = game } }), place:GetService("ReplicatedStorage")
end

Spec["every full name resolves to its instance, dots in names included"] = function()
	local Path, storage = resolver()
	local card = make("Card", storage)
	for _, instance in { card, make("Card.story", card), make("v1.2", make("Card.old", storage)), make("Deep", make("a.b.c", storage)) } do
		for _, path in { instance:GetFullName(), `game.{instance:GetFullName()}` } do
			local found, why = Path.Resolve(path)
			assert(found == instance, `{path}: {why}`)
		end
	end
end

Spec["a path that names nothing says how far it got"] = function()
	local Path, storage = resolver()
	make("Shelf", make("Card", storage))
	local found, why = Path.Resolve("ReplicatedStorage.Card.Shelf.Top.Left")
	assert(found == nil and string.find(why, `"Top" isn't under ReplicatedStorage.Card.Shelf`, 1, true), why)
end

return Spec
