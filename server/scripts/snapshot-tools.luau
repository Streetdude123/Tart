--!strict

-- The tool list the server knows before any Studio connects, read straight from the plugin's source.
-- After changing a Tool.Definition: lune run server/scripts/snapshot-tools write

local fs = require("@lune/fs")
local luau = require("@lune/luau")
local process = require("@lune/process")
local serde = require("@lune/serde")

local TOOLS_FOLDER = "src/plugin/Tools"
local SNAPSHOT_PATH = "server/plugin-tools.json"
local ENGINE_GLOBALS = {
	"script", "game", "workspace", "plugin", "Enum", "Instance", "Vector3", "Vector2", "CFrame", "Color3", "BrickColor",
	"UDim", "UDim2", "Rect", "Ray", "Region3", "NumberRange", "NumberSequence", "NumberSequenceKeypoint",
	"ColorSequence", "ColorSequenceKeypoint", "TweenInfo", "RaycastParams", "OverlapParams", "Random", "DateTime", "Font",
}

local Snapshot = {}

-- Stands in for the engine and every sibling module: a definition is plain data that needs neither.
local anything: any = {}
local function returnAnything(): any
	return anything
end
setmetatable(anything, {
	__index = returnAnything,
	__call = returnAnything,
	__add = returnAnything,
	__sub = returnAnything,
	__mul = returnAnything,
	__div = returnAnything,
	__unm = returnAnything,
})

local function readDefinition(fileName: string): any
	local environment: { [string]: any } = { require = returnAnything }
	for _, name: string in ENGINE_GLOBALS do
		environment[name] = anything
	end
	local source: string = fs.readFile(`{TOOLS_FOLDER}/{fileName}`)
	local run: any = luau.load(source, { debugName = fileName, environment = environment })
	return run().Definition
end

function Snapshot.Build(): string
	local definitions: { any } = {}
	for _, fileName: string in fs.readDir(TOOLS_FOLDER) do
		if not string.find(fileName, "%.luau$") then continue end
		table.insert(definitions, readDefinition(fileName))
	end
	table.sort(definitions, function(a: any, b: any): boolean
		return a.name < b.name
	end)
	return serde.encode("json", definitions, true) .. "\n"
end

function Snapshot.Read(): string
	return (string.gsub(fs.readFile(SNAPSHOT_PATH), "\r\n", "\n"))
end

if process.args[1] == "write" then
	fs.writeFile(SNAPSHOT_PATH, Snapshot.Build())
end

return Snapshot
