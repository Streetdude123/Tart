--!strict

export type Round = { phase: string, map: string, target: number, bonusSpecies: string }

local RoundState: Round = {
	phase = "lobby",
	map = "none",
	target = 0,
	bonusSpecies = "none",
}

return RoundState
