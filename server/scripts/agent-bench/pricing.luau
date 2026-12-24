--!strict

-- `lune run pricing <json>`: runs the game's pricing modules, given by name, on each case and prints the answers as JSON.

local luau = require("@lune/luau")
local process = require("@lune/process")
local serde = require("@lune/serde")

local input: { sources: { [string]: string }, cases: { { any } } } = serde.decode("json", process.args[1])

local loaded: { [string]: any } = {}
local function load(name: string): any
	if loaded[name] == nil then
		local folder = setmetatable({}, { __index = function(_: any, sibling: string): string return sibling end })
		folder.WaitForChild = function(_: any, sibling: string): string return sibling end
		local environment = { script = { Parent = folder }, require = load }
		loaded[name] = (luau.load(input.sources[name], { debugName = name, environment = environment }) :: any)()
	end
	return loaded[name]
end

local ok, answers = pcall(function(): any
	local pricing = load("Pricing")
	local given = {}
	for index, case in input.cases do
		given[index] = pricing.sellValue(case[1], case[2], case[3])
	end
	return given
end)
print(serde.encode("json", if ok then { answers = answers } else { problem = tostring(answers) }))
