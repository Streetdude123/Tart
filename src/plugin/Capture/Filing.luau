--!strict

-- Has the Tart server take a picture that Studio wrote to disk, for the sheet of the call this is part of.

local Bridge = require(script.Parent.Parent.Bridge)
local Scope = require(script.Parent.Parent.Exec.Scope)
local Shutter = require(script.Parent.Shutter)

-- With `zero`, on os.clock, its label says how long after that it was drawn.
export type Picture = { name: string?, zero: number? }

local Filing = {}

-- Yields until the server has it, and returns what went wrong, if anything did. It is asked as soon as the file is there:
-- any Studio that starts empties the folder, of the files of those that are running too.
function Filing.File(exposure: Shutter.Exposure, picture: Picture): string?
	local problem = Shutter.UntilWritten(exposure, Scope.Deadline())
	if problem then return problem end
	local _, reply = Bridge.Post({
		kind = "picture",
		asked = exposure.asked,
		written = exposure.written,
		name = picture.name,
		at = if picture.zero then (exposure.drawnAt :: number) - picture.zero else nil,
	})
	return if reply == "" then nil else reply
end

return Filing
