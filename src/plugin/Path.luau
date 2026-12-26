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

local function split(path: string): { string }
	local segments: { string } = {}
	for segment in string.gmatch(path, "[^%.]+") do
		table.insert(segments, segment)
	end
	return segments
end

-- The names from the service down. What to send where a path is read by something other than Resolve, since a dotted
-- one can't tell a dot in a name from a step.
function Path.Names(instance: Instance): { string }
	local names: { string } = {}
	local at: Instance? = instance
	while at and at ~= game do
		table.insert(names, 1, at.Name)
		at = at.Parent
	end
	return names
end

-- A name can hold dots of its own ("Card.story"), so a segment is also tried joined to the ones after it.
-- Returns what the segments name, or else how far they led: the last instance found and the segment missing there.
local function descend(from: Instance, segments: { string }, at: number): (Instance?, Instance, number)
	if at > #segments then return from, from, at end
	local deepest: Instance, missing: number = from, at
	for last = at, #segments do
		local child = from:FindFirstChild(table.concat(segments, ".", at, last))
		if not child then continue end
		local found, reached, stuck = descend(child, segments, last + 1)
		if found then return found, found, stuck end
		if stuck > missing then deepest, missing = reached, stuck end
	end
	return nil, deepest, missing
end

function Path.Resolve(path: string): (Instance?, string?)
	local segments = split(path)
	local first: number = if segments[1] == "game" then 2 else 1
	local start: Instance = game
	-- Luau's own name for it.
	if segments[first] == "workspace" then segments[first] = "Workspace" end
	if segments[first] then
		-- A service that has never been touched isn't a child of game yet, so FindFirstChild
		-- alone would miss half the DataModel.
		local ok, service = pcall(game.GetService, game, segments[first])
		if ok and service then
			start = service
			first += 1
		end
	end
	local found, reached, missing = descend(start, segments, first)
	if found then return found, nil end
	-- People leave Workspace out.
	local inside, further, stuck = descend(game:GetService("Workspace"), segments, if segments[1] == "game" then 2 else 1)
	if inside then return inside, nil end
	if stuck > missing then reached, missing = further, stuck end
	return nil, `no instance at "{path}" -- "{segments[missing]}" isn't under {reached:GetFullName()}`
end

-- Like Resolve, but on a client it gives the player's own copy, which is the one that runs.
function Path.ResolveRunning(path: string): (Instance?, string?)
	local player: any = Players.LocalPlayer
	local plain = string.gsub(path, "^game%.", "")
	for original, copy in CLIENT_COPIES do
		if not player or string.sub(plain, 1, #original + 1) ~= original .. "." then continue end
		local container: Instance? = if copy == "Character" then player.Character else player:FindFirstChild(copy)
		local found = if container then descend(container, split(string.sub(plain, #original + 2)), 1) else nil
		if found then return found, nil end
		return nil, `this player has no copy of {path} in {copy}, and the original doesn't run`
	end
	return Path.Resolve(path)
end

return Path
