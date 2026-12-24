--!strict

local BulkBonus = require(script.Parent.BulkBonus)
local Species = require(script.Parent.Species)

local Pricing = {}

local PASS_MULTIPLIER = 2

-- What a player is paid for `count` fish of one species.
function Pricing.sellValue(speciesName: string, count: number, hasPass: boolean): number
	local species = Species[speciesName]
	if not species or count <= 0 then return 0 end

	local total = species.price * count
	local bonus = BulkBonus.shareFor(count)
	if bonus > 0 then
		total *= bonus
	end
	if hasPass then
		total *= PASS_MULTIPLIER
	end
	return math.floor(total)
end

return Pricing
