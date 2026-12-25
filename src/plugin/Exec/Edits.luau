--!strict

-- Applies `edits` to a script's text. The same rule and words as applyEdits in the server's luau-history.ts, which does
-- it for the Luau an agent sent. tests/edits.json holds both to it.

export type Edit = { old: string, new: string }

local PREVIEW_CHARS = 80
local ESCAPES = { ["\\"] = "\\\\", ['"'] = '\\"', ["\n"] = "\\n", ["\r"] = "\\r", ["\t"] = "\\t" }

local Edits = {}

local function quoted(text: string): string
	local cut = utf8.offset(text, PREVIEW_CHARS + 1)
	local shown = if cut then string.sub(text, 1, cut - 1) else text
	return `"{string.gsub(shown, '[\\"\n\r\t]', ESCAPES)}"`
end

-- How often `text` is in `source`, and where the first one begins.
local function count(source: string, text: string): (number, number)
	local matches, first, from = 0, 0, 1
	while true do
		local at = string.find(source, text, from, true)
		if not at then return matches, first end
		if matches == 0 then first = at end
		matches += 1
		from = at + #text
	end
end

function Edits.LineEnds(text: string, isWindows: boolean): string
	local plain = string.gsub(text, "\r\n", "\n")
	return if isWindows then (string.gsub(plain, "\n", "\r\n")) else plain
end

-- The edited text, or why there is none. Each edit applies to what the one before it left.
function Edits.Apply(source: string, edits: any): (string?, string?)
	if type(edits) ~= "table" or #edits == 0 then return nil, "`edits` must be a non-empty array of {old, new} strings." end
	for _, edit in edits do
		if type(edit) ~= "table" or type(edit.old) ~= "string" or edit.old == "" or type(edit.new) ~= "string" then
			return nil, "`edits` must be a non-empty array of {old, new} strings."
		end
	end

	-- An agent sees one kind of line end and sends it, whichever the script has.
	local isWindows = string.find(source, "\r\n", 1, true) ~= nil
	for index, edit in edits :: { Edit } do
		local old = Edits.LineEnds(edit.old, isWindows)
		local matches, at = count(source, old)
		if matches ~= 1 then
			local problem = if matches == 0 then "was not found" else `matches {matches} places, so add surrounding text to make it unique`
			return nil, `edits[{index - 1}]: old {quoted(edit.old)} {problem}. Nothing ran and no edit was kept.`
		end
		source = string.sub(source, 1, at - 1) .. Edits.LineEnds(edit.new, isWindows) .. string.sub(source, at + #old)
	end
	return source, nil
end

return Edits
