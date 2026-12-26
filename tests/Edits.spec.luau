--!strict

local fs = require("@lune/fs")
local serde = require("@lune/serde")

local loadPlugin = require("./loadPlugin")

local Edits = loadPlugin("Exec/Edits")

local Spec: { [string]: () -> () } = {}

Spec["a script in Studio is edited by the rule the server has for sent Luau"] = function()
	for index, case in serde.decode("json", fs.readFile("tests/edits.json")) :: { any } do
		local result, problem = Edits.Apply(case.source, case.edits)
		assert(result == case.result and problem == case.error, `case {index}: {result or problem}`)
	end
end

-- Path.ResolveScript and what a script holds, for Playtest/Replacement.
local function reader(source: string): any
	return loadPlugin("Playtest/Replacement", { modules = {
		Edits = Edits,
		Path = { ResolveScript = function(path: string): (any, string?)
			if path ~= "Shop" then return nil, `nothing at {path}` end
			return { Name = "Shop" }, nil
		end },
		Swap = { ReadSource = function(): string return source end },
	} })
end

Spec["a script is given whole or as edits, and what doesn't fit names the script"] = function()
	local Replacement = reader("return 1")
	local whole = Replacement.Read({ script = "Shop", source = "return 2" })
	assert(whole.source == "return 2" and whole.before == "return 1" and not whole.isEdited)
	local edited = Replacement.Read({ script = "Shop", edits = { { old = "1", new = "3" } } })
	assert(edited.source == "return 3" and edited.before == "return 1" and edited.isEdited)

	local refused: { { any } } = {
		{ { script = "Shop" }, "needs `source` or `edits`" },
		{ { script = "Shop", source = "a", edits = {} }, "and not both" },
		{ { script = "Shop", source = "" }, "non-empty string" },
		{ { script = "Shopp", source = "a" }, "nothing at Shopp" },
		{ { script = "Shop", edits = { { old = "2", new = "3" } } }, 'Shop: edits[0]: old "2" was not found' },
		{ { script = "Shop", edits = { { old = "return 1", new = "" } } }, "leave nothing" },
	}
	for _, case in refused do
		local result, problem = Replacement.Read(case[1])
		assert(result == nil and string.find(problem, case[2], 1, true), problem)
	end
end

return Spec
