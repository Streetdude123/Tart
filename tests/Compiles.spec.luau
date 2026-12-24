--!strict

local fs = require("@lune/fs")
local luau = require("@lune/luau")

local ROOT = "src/plugin"

local Spec = {}

-- Rojo builds a script that can't even be parsed, and the specs never load the entry script.
Spec["every script of the plugin compiles"] = function()
	local problems: { string } = {}
	local count: number = 0
	local function visit(folder: string)
		for _, name in fs.readDir(folder) do
			local path = `{folder}/{name}`
			if fs.isDir(path) then
				visit(path)
			elseif string.find(name, "%.luau$") then
				count += 1
				local ok, problem = pcall(luau.compile, fs.readFile(path))
				if not ok then table.insert(problems, `{path}: {problem}`) end
			end
		end
	end
	visit(ROOT)
	assert(count > 0, `no scripts in {ROOT}`)
	assert(#problems == 0, table.concat(problems, "\n"))
end

return Spec
