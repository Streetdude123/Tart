--!strict

-- Carries a script's own text inside the text that replaces it, as a comment at the end. Whatever keeps the
-- replacement (an autosave, a Team Create sync, a crash recovery file) keeps the way back with it.

local Source = require(script.Parent.Parent.Exec.Source)

local MARK = "GIZMO_ORIGINAL"

local Original = {}

-- Returns nil and why when both don't fit in one script. Source.Write could take more, but it yields, and putting an
-- original back must not.
function Original.Attach(replacement: string, original: string): (string?, string?)
	local level = ""
	while string.find(original, `]{level}]`, 1, true) or string.sub(original, -#level - 1) == `]{level}` do
		level ..= "="
	end
	local carried = `{replacement}\n--[{level}[{MARK}\n{original}]{level}]`
	if #carried <= Source.MAX then return carried, nil end
	return nil, `the replacement ({#replacement}) and the original it has to carry ({#original}) are {Source.Sized(#carried)}`
end

-- Whether `source` was made by Attach, even if someone has edited it since.
function Original.IsIn(source: string): boolean
	return string.find(source, `\n%-%-%[=*%[{MARK}\n`) ~= nil
end

-- The original inside `source`, or nil when it isn't a replacement or its end was edited.
function Original.Read(source: string): string?
	local from = 1
	while true do
		local start, stop, level = string.find(source, `\n%-%-%[(=*)%[{MARK}\n`, from)
		if not start or not stop then return nil end
		local close = `]{level}]`
		local ends = string.find(source, close, stop + 1, true)
		if ends and ends + #close - 1 == #source then return string.sub(source, stop + 1, ends - 1) end
		from = stop + 1
	end
end

return Original
