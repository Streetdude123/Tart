--!strict

local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local Analytics = require(script.Parent.Analytics)
local Footwork = require(script.Parent.Footwork)

type Point = { x: number, y: number, t: number, frame: number }
type Job = { stage: number, knots: { { number } }, band: number, wound: number, isReal: boolean }

local KNOT_REACH = 28
local LONGEST_GAP = 110
local BAND_REACH = 24

local net = ReplicatedStorage:WaitForChild("Remotes"):WaitForChild("Net") :: RemoteEvent
local random = Random.new()
local jobs: { [Player]: Job } = {}

local function deal(): Job
	local knots: { { number } } = {}
	local ys = { -80, -40, 0, 40, 80 }
	random:Shuffle(ys)
	local xs = { -160, -80, 0, 80, 160 }
	random:Shuffle(xs)
	for index = 1, 5 do
		knots[index] = { xs[index], ys[index] }
	end
	return { stage = 1, knots = knots, band = random:NextInteger(-40, 120), wound = 0, isReal = true }
end

local function frames(path: { Point }): number
	local count = 1
	for index = 2, #path do
		if path[index].frame ~= path[index - 1].frame then count += 1 end
	end
	return count
end

local function gap(a: Point, b: Point): number
	return math.sqrt((a.x - b.x) ^ 2 + (a.y - b.y) ^ 2)
end

local function passes(a: Point, b: Point, knot: { number }): boolean
	local length = gap(a, b)
	local along = if length < 0.01 then 0 else math.clamp(((knot[1] - a.x) * (b.x - a.x) + (knot[2] - a.y) * (b.y - a.y)) / length ^ 2, 0, 1)
	local x, y = a.x + (b.x - a.x) * along, a.y + (b.y - a.y) * along
	return math.sqrt((x - knot[1]) ^ 2 + (y - knot[2]) ^ 2) <= KNOT_REACH
end

local function thread(job: Job, path: { Point }): string?
	if frames(path) < 7 then return "The thread snapped: too fast" end
	local due = 1
	for index = 2, #path do
		if gap(path[index - 1], path[index]) > LONGEST_GAP then return "The thread snapped: too fast" end
		while job.knots[due] and passes(path[index - 1], path[index], job.knots[due]) do
			due += 1
		end
	end
	return if due > 5 then nil else `Only {due - 1} of 5 knots caught in one go`
end

local function wind(job: Job, path: { Point }): string?
	for index = 2, #path do
		local a, b = path[index - 1], path[index]
		local far, near = math.max(math.abs(a.x), math.abs(a.y), math.abs(b.x), math.abs(b.y)), math.min(math.sqrt(a.x ^ 2 + a.y ^ 2), math.sqrt(b.x ^ 2 + b.y ^ 2))
		if far > 130 or near < 15 then continue end
		local turned = (math.atan2(b.y, b.x) - math.atan2(a.y, a.x) + math.pi) % (2 * math.pi) - math.pi
		if math.abs(turned) < math.rad(130) then job.wound = math.max(0, job.wound + turned) end
	end
	local turns = job.wound / (2 * math.pi)
	return if turns >= 1.95 then nil else `{string.format("%.1f", turns)} of 2 turns clockwise`
end

local function tighten(job: Job, path: { Point }): string?
	local first, last = path[1], path[#path]
	if math.abs(first.x + 150) > 30 or math.abs(first.y) > 40 then return "Take the peg by its handle" end
	if frames(path) < 4 then return "The peg slipped: too fast" end
	return if math.abs(last.x - job.band) <= BAND_REACH then nil elseif last.x < job.band then "Too loose, the peg sprang back" else "Too tight, the peg sprang back"
end

local HINTS = { "Lead the thread through knots 1 to 5 in one stroke", "Wind the reel two turns clockwise", "Pull the peg and let go in the green" }

net.OnServerEvent:Connect(function(player: Player, path: { Point }?)
	local job = jobs[player] or deal()
	jobs[player] = job
	if path == nil then return net:FireClient(player, job.stage, HINTS[job.stage], job.knots, job.band) end
	if type(path) ~= "table" or type(path[1]) ~= "table" or job.stage > 3 then return end
	local problem = if job.stage == 1 then thread(job, path) elseif job.stage == 2 then wind(job, path) else tighten(job, path)
	task.wait(0.2)
	job.isReal = job.isReal and Footwork.pressed(player, "MouseButton1", os.clock())
	if problem then return net:FireClient(player, job.stage, problem, job.knots, job.band) end
	job.stage += 1
	if job.stage <= 3 then return net:FireClient(player, job.stage, HINTS[job.stage], job.knots, job.band) end
	local number, strength = random:NextInteger(100, 999), random:NextInteger(51, 99)
	net:FireClient(player, job.stage, `Net {number} is mended and holds {strength} kg`, job.knots, job.band)
	Analytics.send("net", { number = number, strength = strength, real = job.isReal })
end)
Players.PlayerRemoving:Connect(function(player: Player)
	jobs[player] = nil
end)

Footwork.start()
