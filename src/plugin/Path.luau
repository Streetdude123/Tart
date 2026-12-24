--!strict
--!optimize 2

-- Turns a dotted DataModel path like "Workspace.Rig.Torso" into the Instance it names, and says
-- which segment went missing when it can't. Every tool that takes a `root` argument goes through
-- this, so they all fail the same readable way.

local Players = game:GetService("Players")

-- Where a client runs its own copy of what these hold.
local CLIENT_COPIES: { [string]: string } = {
	["StarterPlayer.StarterPlayerScripts"] = "PlayerScripts",
	["StarterPlayer.StarterCharacterScripts"] = "Character",
	StarterGui = "PlayerGui",
	StarterPack = "Backpack",
}

local Path = {}

function Path.Resolve(path: string): (Instance?, string?)
	local current: Instance = game
	for segment in string.gmatch(path, "[^%.]+") do
		if current == game then
			if segment == "game" then
				continue
			end
			-- A service that has never been touched isn't a child of game yet, so FindFirstChild
			-- alone would miss half the DataModel.
			local ok, service = pcall(game.GetService, game, segment)
			if ok and service then
				current = service
				continue
			end
		end

		local child = current:FindFirstChild(segment)
		if not child then
			return nil, `no instance at "{path}" -- "{segment}" isn't under {current:GetFullName()}`
		end
		current = child
	end
	return current, nil
end

-- Like Resolve, but on a client it gives the player's own copy, which is the one that runs.
function Path.ResolveRunning(path: string): (Instance?, string?)
	local player: any = Players.LocalPlayer
	local plain = string.gsub(path, "^game%.", "")
	for original, copy in CLIENT_COPIES do
		if not player or string.sub(plain, 1, #original + 1) ~= original .. "." then continue end
		local current: Instance? = if copy == "Character" then player.Character else player:FindFirstChild(copy)
		for segment in string.gmatch(string.sub(plain, #original + 2), "[^%.]+") do
			current = if current then current:FindFirstChild(segment) else nil
		end
		if current then return current, nil end
		return nil, `this player has no copy of {path} in {copy}, and the original doesn't run`
	end
	return Path.Resolve(path)
end

return Path
