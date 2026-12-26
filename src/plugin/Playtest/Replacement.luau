--!strict

-- What playtest and apply_fix are asked to put in a script's place: its whole new Source, or edits to the one it has.

local Edits = require(script.Parent.Parent.Exec.Edits)
local Path = require(script.Parent.Parent.Path)
local Swap = require(script.Parent.Swap)

export type Replacement = Swap.Replacement & { before: string, isEdited: boolean }

local Replacement = {}

-- Reads the script and works out its new Source, or says why it can't. Changes nothing.
function Replacement.Read(given: any): (Replacement?, string?)
	if type(given) ~= "table" or type(given.script) ~= "string" then return nil, "each script needs its path in `script`" end
	local name: string = given.script
	if (given.source == nil) == (given.edits == nil) then return nil, `{name} needs \`source\` or \`edits\`, and not both` end
	if given.source ~= nil and (type(given.source) ~= "string" or given.source == "") then return nil, `{name}: source must be a non-empty string` end

	local instance, unknown = Path.ResolveScript(name)
	if not instance then return nil, unknown end
	local before, unreadable = Swap.ReadSource(instance)
	if not before then return nil, unreadable end
	if given.source then return { instance = instance, before = before, source = given.source, isEdited = false }, nil end

	local edited, problem = Edits.Apply(before, given.edits)
	if not edited then return nil, `{name}: {problem}` end
	if edited == "" then return nil, `{name}: the edits leave nothing of it` end
	return { instance = instance, before = before, source = edited, isEdited = true }, nil
end

-- The same for a list of them.
function Replacement.ReadAll(given: any): ({ Replacement }?, string?)
	if type(given) ~= "table" then return nil, "scripts must be an array of { script, edits } or { script, source }" end
	local replacements: { Replacement } = {}
	for _, entry in given do
		local replacement, problem = Replacement.Read(entry)
		if not replacement then return nil, problem end
		table.insert(replacements, replacement)
	end
	return replacements, nil
end

return Replacement
