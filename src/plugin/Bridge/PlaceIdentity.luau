--!strict

-- What a place is called and what its saved libraries and ledger are filed under.

local PlaceIdentity = {}

local FNV_OFFSET = 2166136261

local function hash(text: string): string
	local value = FNV_OFFSET
	for index = 1, #text do
		value = bit32.bxor(value, string.byte(text, index))
		-- times the FNV prime 16777619, split up because the product overflows a double
		value = (value * 403 + bit32.lshift(value, 24)) % 0x100000000
	end
	return string.format("%08x", value)
end

-- Only a published place has a PlaceId. A local file is known by its name, which game.Name holds
-- with its extension; anything else falls back to one GUID per machine.
function PlaceIdentity.For(placeId: number, name: string, getGuid: (() -> string)?): (string, string)
	if placeId ~= 0 then
		return tostring(placeId), if name ~= "" then name else "Unsaved Place"
	end

	local file = string.match(name, "^(.+)%.rbxlx?$")
	if file then
		local slug = string.sub((string.gsub(file, "[^%w_%-]+", "_")), 1, 40)
		return `file-{slug}-{hash(name)}`, file
	end
	return if getGuid then getGuid() else "0", if name == "" or name == "Game" then "Unsaved Place" else name
end

return PlaceIdentity
