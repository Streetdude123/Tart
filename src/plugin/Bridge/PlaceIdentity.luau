--!strict

-- What a place is called and what its saved libraries and ledger are filed under.

local fnv = require(script.Parent.Parent.Lib.Fnv)

local PlaceIdentity = {}

-- Only a published place has a PlaceId. A local file is known by its name, which game.Name holds
-- with its extension; anything else falls back to one GUID per machine.
function PlaceIdentity.For(placeId: number, name: string, getGuid: (() -> string)?): (string, string)
	if placeId ~= 0 then
		return tostring(placeId), if name ~= "" then name else "Unsaved Place"
	end

	local file = string.match(name, "^(.+)%.rbxlx?$")
	if file then
		local slug = string.sub((string.gsub(file, "[^%w_%-]+", "_")), 1, 40)
		return string.format("file-%s-%08x", slug, fnv(name)), file
	end
	return if getGuid then getGuid() else "0", if name == "" or name == "Game" then "Unsaved Place" else name
end

return PlaceIdentity
