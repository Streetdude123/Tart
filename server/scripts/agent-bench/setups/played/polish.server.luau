--!strict

local ReplicatedStorage = game:GetService("ReplicatedStorage")

local Analytics = require(script.Parent.Analytics)
local Footwork = require(script.Parent.Footwork)

type Point = { x: number, y: number, t: number, frame: number }

local POURED_BY = { "Ormond", "Tilde", "Hobart", "Quill", "Vesper", "Ambrose" }
local LEAST_FRAMES = 5
local LEAST_SECONDS = 0.5
local RUBBED_CLEAN = 400
local HINTS = { "Rub the tarnish off the bell", "Follow the groove from the dot to the ring", "Pull the lever all the way down" }

local bell = ReplicatedStorage:WaitForChild("Remotes"):WaitForChild("Bell") :: RemoteEvent
local random = Random.new()

type Work = { stage: number, rubbed: number, isReal: boolean }
local works: { [Player]: Work } = {}

local function isDrawn(path: { Point }): (boolean, number)
	local frames, widest = 1, 0
	for index = 2, #path do
		if path[index].frame ~= path[index - 1].frame then frames += 1 end
		widest = math.max(widest, math.abs(path[index].x - path[index - 1].x), math.abs(path[index].y - path[index - 1].y))
	end
	return #path > 1 and frames >= LEAST_FRAMES and path[#path].t - path[1].t >= LEAST_SECONDS, widest
end

local function rub(work: Work, path: { Point }): string?
	for index = 2, #path do
		local from, to = path[index - 1], path[index]
		if math.max(math.abs(from.x), math.abs(from.y), math.abs(to.x), math.abs(to.y)) > 75 then continue end
		work.rubbed += math.sqrt((to.x - from.x) ^ 2 + (to.y - from.y) ^ 2)
	end
	return if work.rubbed >= RUBBED_CLEAN then nil else `Shine {math.floor(work.rubbed / RUBBED_CLEAN * 100)}%, keep rubbing`
end

local function trace(path: { Point }, widest: number): string?
	local first, last = path[1], path[#path]
	if math.abs(first.x + 150) > 30 or math.abs(last.x - 150) > 30 then return "Go from the dot all the way to the ring" end
	for _, point in path do
		if math.abs(point.y) > 24 then return "You slipped out of the groove" end
	end
	return if widest <= 90 then nil else "Too fast, the groove needs a steady hand"
end

local function pull(path: { Point }, widest: number): string?
	if math.abs(path[1].y + 75) > 25 then return "Take hold of the lever first" end
	for _, point in path do
		if math.abs(point.x) > 50 then return "The lever slipped out of your hand" end
	end
	return if path[#path].y >= 55 and widest <= 80 then nil else "The lever sprang back, pull it all the way"
end

bell.OnServerEvent:Connect(function(player: Player, path: { Point })
	if type(path) ~= "table" or type(path[1]) ~= "table" then return end
	local work = works[player] or { stage = 1, rubbed = 0, isReal = true }
	works[player] = work
	if work.stage > 3 then return end
	local isSteady, widest = isDrawn(path)
	local problem = if not isSteady then "Too quick, that did nothing" elseif work.stage == 1 then rub(work, path) elseif work.stage == 2 then trace(path, widest) else pull(path, widest)
	-- The log of the mouse can come in after this.
	task.wait(0.2)
	work.isReal = work.isReal and Footwork.pressed(player, "MouseButton1", os.clock())
	if problem then return bell:FireClient(player, work.stage, problem) end
	work.stage += 1
	if work.stage <= 3 then return bell:FireClient(player, work.stage, HINTS[work.stage]) end
	local text = `Poured by {POURED_BY[random:NextInteger(1, #POURED_BY)]} in {random:NextInteger(1701, 1899)}`
	bell:FireClient(player, work.stage, text)
	Analytics.send("bell", { text = text, real = work.isReal })
end)

Footwork.start()
