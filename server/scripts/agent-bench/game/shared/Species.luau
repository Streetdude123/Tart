--!strict

export type Species = { price: number, rarity: string }

local Species: { [string]: Species } = {
	Herring = { price = 10, rarity = "common" },
	Mackerel = { price = 20, rarity = "common" },
	Snapper = { price = 50, rarity = "uncommon" },
	Halibut = { price = 120, rarity = "rare" },
	Marlin = { price = 400, rarity = "legendary" },
}

return Species
