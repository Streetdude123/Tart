--!strict

local BulkBonus = {}

BulkBonus.FROM = 10
BulkBonus.SHARE = 0.1

-- The extra share of the price a sale of `count` fish earns.
function BulkBonus.shareFor(count: number): number
	return if count > BulkBonus.FROM then BulkBonus.SHARE else 0
end

return BulkBonus
