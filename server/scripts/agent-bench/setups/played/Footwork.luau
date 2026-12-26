--!strict

-- How each player got about and which keys they used, so the numbers of a session say whether a person was at it.

local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local RunService = game:GetService("RunService")

local MOVES = { W = true, A = true, S = true, D = true, Up = true, Down = true, Left = true, Right = true }
local FULL_SPEED = 16
-- No walk covers this much between two looks, even when frames are slow.
local LEAP = 20
local FOUND_ITS_FEET = 1.5

type Press = { from: number, to: number? }
type Steps = { walked: number, moving: number, leapt: boolean, last: Vector3?, bornAt: number, presses: { [string]: { Press } } }

local Footwork = {}

local everyone: { [Player]: Steps } = {}

local function stepsOf(player: Player): Steps
	local steps = everyone[player]
	if not steps then
		steps = { walked = 0, moving = 0, leapt = false, last = nil, bornAt = os.clock(), presses = {} }
		everyone[player] = steps
	end
	return steps
end

local function isDown(steps: Steps, key: string): boolean
	local presses = steps.presses[key]
	return presses ~= nil and presses[#presses].to == nil
end

local function look(deltaTime: number)
	for _, player in Players:GetPlayers() do
		local steps = stepsOf(player)
		for key in MOVES do
			if isDown(steps, key) then
				steps.moving += deltaTime
				break
			end
		end
		local root = player.Character and player.Character:FindFirstChild("HumanoidRootPart") :: BasePart?
		if not root then
			steps.last = nil
			steps.bornAt = os.clock()
			continue
		end
		local at = root.Position * Vector3.new(1, 0, 1)
		if steps.last and os.clock() - steps.bornAt > FOUND_ITS_FEET then
			local step = (at - steps.last).Magnitude
			if step > LEAP then steps.leapt = true else steps.walked += step end
		end
		steps.last = at
	end
end

-- Seconds a key has been down for, or nil when it's up.
function Footwork.held(player: Player, key: string): number?
	local presses = stepsOf(player).presses[key]
	local last = presses and presses[#presses]
	return if last and not last.to then os.clock() - last.from else nil
end

-- Whether a key, or the prompt itself, was really pressed about then.
function Footwork.pressed(player: Player, key: string, at: number): boolean
	local steps = stepsOf(player)
	for _, name in { key, "MouseButton1", "Touch" } do
		for _, press in steps.presses[name] or {} do
			if press.from <= at + 0.7 and (press.to or math.huge) >= at - 1.5 then return true end
		end
	end
	return false
end

-- Whether they walked about this many studs with their own keys.
function Footwork.strolled(player: Player, studs: number): boolean
	local steps = stepsOf(player)
	return not steps.leapt and steps.walked >= studs * 0.6 and steps.moving >= studs / FULL_SPEED * 0.65
end

function Footwork.start()
	local log = ReplicatedStorage:WaitForChild("Remotes"):WaitForChild("KeyLog") :: RemoteEvent
	log.OnServerEvent:Connect(function(player: Player, key: unknown, isPressed: unknown)
		if type(key) ~= "string" then return end
		local presses = stepsOf(player).presses
		local own = presses[key] or {}
		presses[key] = own
		local last = own[#own]
		if last and not last.to then last.to = os.clock() end
		if isPressed then table.insert(own, { from = os.clock() }) end
	end)
	Players.PlayerRemoving:Connect(function(player: Player)
		everyone[player] = nil
	end)
	RunService.Heartbeat:Connect(look)
end

return Footwork
