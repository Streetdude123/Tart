--!strict

-- Walks the player's character with its own movement keys, along a path where there is one. Never moves it any other way, so
-- what stops a player stops this.

local PathfindingService = game:GetService("PathfindingService")
local Players = game:GetService("Players")

local Deadline = require(script.Parent.Parent.Parent.Exec.Deadline)
local Input = require(script.Parent.Parent.Input)
local Scope = require(script.Parent.Parent.Parent.Exec.Scope)
local Thing = require(script.Parent.Thing)

type Thing = Thing.Thing

export type Goal = {
	thing: Thing,
	-- Looked at each frame. The walk ends on it, and only then.
	isReached: (root: Vector3) -> boolean,
	-- How far from the thing to stand.
	stand: number,
}

-- Clockwise from ahead, an eighth of a turn apart.
local KEYS: { { string } } = { { "W" }, { "W", "D" }, { "D" }, { "S", "D" }, { "S" }, { "S", "A" }, { "A" }, { "W", "A" } }
local EIGHTH = math.pi / 4
-- Past half an eighth, so it doesn't change keys back and forth between two that are as good.
local CHANGE_KEYS_AT = EIGHTH * 0.65

-- The usual width first, then one that fits a narrow doorway.
local RADII = { 2, 1 }
local SIDES = 8
local FLOOR_BELOW = 30
local MOST_PLANS = 6
-- Studs on along the path to walk toward, so it neither wavers nor cuts corners.
local AHEAD = 3
-- The closer that is, the truer to the path and the more often it changes keys.
local AHEAD_IN_NARROWS = 1.25
local MOVED_ON = 0.5
local BODY_WIDTH, IN_FRONT = 2, 4
local ASIDE_STEP, ASIDE_STEPS = 0.5, 6
local STUCK_SECONDS = 1.2
local STUCK_FRAMES = 6
local PAST_IT = 3
local OFF_PATH = 8
local TARGET_MOVED = 4
local FURTHER_ON = 40
-- What is left of the call to say in how it went.
local SPARE_SECONDS = 0.5
local SLACK_SECONDS = 10

local Walk = {}

type Body = { character: any, humanoid: any, root: any }
type Leg = { to: Vector3, isJump: boolean }

local function flat(way: Vector3): Vector3
	return Vector3.new(way.X, 0, way.Z)
end

local function body(): Body
	local character: any = Players.LocalPlayer.Character
	local humanoid = character and character:FindFirstChildOfClass("Humanoid")
	local root = character and character:FindFirstChild("HumanoidRootPart")
	if not humanoid or not root then error("the player has no character to walk with now", 0) end
	return { character = character, humanoid = humanoid, root = root }
end

-- Why no key would move it, which no wall explains.
local function heldBy(own: Body): string?
	local humanoid = own.humanoid
	if Players.LocalPlayer.Character ~= own.character or humanoid.Health <= 0 then return "the character died" end
	if own.root.Anchored then return "the character is anchored" end
	if humanoid.Sit then return 'the character is sitting: input.Tap("Space") gets it up' end
	if humanoid.WalkSpeed <= 0 then return "the character's WalkSpeed is 0" end
	return nil
end

local function canJump(humanoid: any): boolean
	return (if humanoid.UseJumpPower then humanoid.JumpPower else humanoid.JumpHeight) > 0
end

local function floorUnder(at: Vector3, ignored: { Instance }): Vector3?
	local parameters = RaycastParams.new()
	parameters.FilterType = Enum.RaycastFilterType.Exclude
	parameters.FilterDescendantsInstances = ignored
	parameters.RespectCanCollide = true
	local hit = workspace:Raycast(at + Vector3.yAxis, Vector3.new(0, -FLOOR_BELOW, 0), parameters)
	return hit and hit.Position
end

-- Where to stand for it, best first: on the side of whoever comes, with nothing between it and the thing.
local function spotsFor(own: Body, goal: Goal): { Vector3 }
	local thing = goal.thing
	local from: Vector3 = own.root.Position
	local ignored: { Instance } = { own.character }
	if not thing.instance then
		local at = thing.point()
		return { floorUnder(at, ignored) or at }
	end

	local frame, size = thing.box()
	table.insert(ignored, thing.instance)
	local middle = frame.Position
	-- Of something big, the nearest place is a better start than the middle of a side.
	local nearest = Thing.Nearest(thing, from)
	local toward = flat(from - nearest)
	local first = if toward.Magnitude > 0.1 then math.atan2(toward.Z, toward.X) else 0
	local clear: { Vector3 }, others: { Vector3 } = {}, {}
	for index = 0, SIDES - 1 do
		-- 0, 1, -1, 2, -2 and so on, so the nearest sides come first.
		local angle = first + EIGHTH * (if index % 2 == 1 then (index + 1) / 2 else -index / 2)
		local out = Vector3.new(math.cos(angle), 0, math.sin(angle))
		local edge = if index == 0 then nearest else Thing.Nearest(thing, middle + out * (size.Magnitude + 1))
		local spot = Vector3.new(edge.X, middle.Y, edge.Z) + out * goal.stand
		local floor = floorUnder(spot, ignored)
		if not floor then continue end
		local eye = Vector3.new(floor.X, math.max(floor.Y + 3, middle.Y), floor.Z)
		table.insert(if Thing.Between(eye, middle, thing, false) then others else clear, floor)
	end
	table.move(others, 1, #others, #clear + 1, clear)
	table.insert(clear, middle)
	return clear
end

local function route(own: Body, spot: Vector3, radius: number): { Leg }?
	local path = PathfindingService:CreatePath({
		AgentRadius = radius,
		AgentCanJump = canJump(own.humanoid),
		AgentCanClimb = true,
		WaypointSpacing = math.huge,
	})
	local ok = pcall(path.ComputeAsync, path, own.root.Position, spot)
	if not ok or path.Status ~= Enum.PathStatus.Success then return nil end
	local legs: { Leg } = {}
	for _, waypoint in path:GetWaypoints() do
		table.insert(legs, { to = waypoint.Position, isJump = waypoint.Action == Enum.PathWaypointAction.Jump })
	end
	return if #legs > 0 then legs else nil
end

-- All at once: one by one they take ten times as long, some 0.1 s each.
local function plan(own: Body, goal: Goal): ({ Leg }?, boolean)
	local spots = spotsFor(own, goal)
	local routes: { [number]: { Leg } } = {}
	local count = #RADII * #spots
	local left = count
	for index = 1, count do
		Scope.Task.spawn(function()
			routes[index] = route(own, spots[(index - 1) % #spots + 1], RADII[math.ceil(index / #spots)]) :: any
			left -= 1
		end)
	end
	while left > 0 do
		task.wait()
	end
	for index = 1, count do
		if routes[index] then return routes[index], index > #spots end
	end
	return nil, false
end

-- The keys it holds now. One change is over once the game has seen it.
local function steering(): { Set: (keys: { string }) -> (), Left: () -> () }
	local held: { [string]: boolean } = {}
	local function set(keys: { string })
		local left = 0
		local problem: any = nil
		local function change(method: string, key: string)
			left += 1
			Scope.Task.spawn(function()
				local ok, why = pcall(Input[method], key)
				if not ok then problem = why end
				left -= 1
			end)
		end
		for key in table.clone(held) do
			if table.find(keys, key) then continue end
			held[key] = nil
			change("Release", key)
		end
		for _, key in keys do
			if held[key] then continue end
			held[key] = true
			change("Hold", key)
		end
		while left > 0 do
			task.wait()
		end
		if problem then error(problem, 0) end
	end
	return { Set = set, Left = function() set({}) end }
end

local function sectorOf(way: Vector3, last: number?): number
	-- The default controls take ahead from the camera's right too, which stays level however far it looks down.
	local right = flat((workspace.CurrentCamera :: any).CFrame.RightVector).Unit
	local ahead = Vector3.yAxis:Cross(right)
	local angle = math.atan2(way:Dot(right), way:Dot(ahead))
	if last then
		local off = math.abs((angle - (last - 1) * EIGHTH + math.pi) % (2 * math.pi) - math.pi)
		if off < CHANGE_KEYS_AT then return last end
	end
	return math.round(angle / EIGHTH) % 8 + 1
end

-- What a body would walk into, from here or from `aside` of here.
local function inFront(own: Body, way: Vector3, aside: Vector3?): Instance?
	local parameters = RaycastParams.new()
	parameters.FilterType = Enum.RaycastFilterType.Exclude
	parameters.FilterDescendantsInstances = { own.character }
	parameters.RespectCanCollide = true
	local from: Vector3 = own.root.Position + (aside or Vector3.zero)
	local hit = workspace:Blockcast(CFrame.lookAlong(from, way), Vector3.new(BODY_WIDTH, 3, 0.5), way * IN_FRONT, parameters)
	return hit and hit.Instance
end

-- The way round an edge it hangs on to, such as a door post's: to which side it is least far.
local function clearSide(own: Body, way: Vector3): Vector3?
	local across = Vector3.yAxis:Cross(way)
	local isOpen = { true, true }
	for step = 1, ASIDE_STEPS do
		for side, sign in { 1, -1 } do
			local aside = across * (sign * step * ASIDE_STEP)
			isOpen[side] = isOpen[side] and not Thing.Between(own.root.Position, own.root.Position + aside, nil, false)
			if isOpen[side] and not inFront(own, way, aside) then return across * sign end
		end
	end
	return nil
end

local function away(goal: Goal, root: Vector3): string
	local near = Thing.Nearest(goal.thing, root)
	local up = near.Y - root.Y
	return `{math.ceil(flat(near - root).Magnitude)} studs`
		.. (if math.abs(up) > 6 then ` and {math.round(math.abs(up))} {if up > 0 then "up" else "down"}` else "")
end

-- Walks until `goal.isReached`. Raises where it got to and what stopped it.
function Walk.To(goal: Goal)
	local own = body()
	local thing = goal.thing
	local keys = steering()

	local function stop(why: string): never
		keys.Left()
		local at: Vector3 = own.root.Position
		return error(string.format("stopped at %.0f, %.0f, %.0f, %s from %s: %s", at.X, at.Y, at.Z, away(goal, at), thing.name, why), 0)
	end
	local held = heldBy(own)
	if held then stop(held) end
	if goal.isReached(own.root.Position) then return end

	local legs: { Leg }?, isNarrow: boolean = plan(own, goal)
	local leg, plans = 1, 1
	local start: Vector3 = own.root.Position
	local plannedFor = thing.point()
	local sector: number? = nil
	-- The least there was left to go, where and when that was, and what has been tried since.
	local least, movedAt, tries, framesStill = math.huge, os.clock(), 0, 0
	local seenAt, triedAt = start, start
	local aside: Vector3? = nil

	local function length(from: Vector3): number
		if not legs or leg > #legs then return flat(thing.point() - from).Magnitude end
		local sum = 0
		for index = leg, #legs do
			sum += flat(legs[index].to - from).Magnitude
			from = legs[index].to
		end
		return sum
	end
	local function replan()
		keys.Left()
		sector = nil
		plans += 1
		legs, isNarrow = plan(own, goal)
		leg, start, plannedFor = 1, own.root.Position, thing.point()
		least, movedAt, framesStill = math.huge, os.clock(), 0
	end

	local endsAt = os.clock() + SLACK_SECONDS + 3 * length(start) / own.humanoid.WalkSpeed
	local whole = Scope.Deadline()
	local jumpedLeg = 0
	local lag = 1 / 30

	while true do
		local root: Vector3 = own.root.Position
		local speed: number = own.humanoid.WalkSpeed
		local isDone = legs ~= nil and leg > #legs
		-- Keys come up a frame after they're let go, so it lets go that much before.
		local ahead = if sector then flat(own.root.AssemblyLinearVelocity) * lag else Vector3.zero
		if goal.isReached(root) or goal.isReached(root + ahead) then
			keys.Left()
			sector = nil
			if goal.isReached(own.root.Position) then return end
			root = own.root.Position
		end

		held = heldBy(own)
		if held then stop(held) end
		local left = Deadline.Send(whole)
		if left and left.left < SPARE_SECONDS then
			stop("the call's time is up while it was still on its way. Walk on in another call, or give this one more timeoutSeconds")
		end
		if os.clock() > endsAt then stop("it took far longer than the way should") end

		-- With StreamingEnabled, more of the way may be there by now.
		local isFurther = not legs and flat(root - start).Magnitude > FURTHER_ON
		if (isFurther or (thing.point() - plannedFor).Magnitude > TARGET_MOVED) and plans < MOST_PLANS then
			replan()
			continue
		end

		-- What to walk toward: a little way on along the path, or the thing itself.
		local toward = thing.point()
		if legs and not isDone then
			local to = legs[leg].to
			local line = flat(to - start)
			local gone = if line.Magnitude > 0.1 then flat(root - start):Dot(line.Unit) else math.huge
			if gone >= line.Magnitude - math.max(1, speed * lag) then
				start = to
				leg += 1
				continue
			end
			toward = start + line.Unit * math.min(gone + (if isNarrow or tries > 0 then AHEAD_IN_NARROWS else AHEAD), line.Magnitude)
			-- Pushed or carried away from it.
			if flat(root - toward).Magnitude > OFF_PATH and plans < MOST_PLANS then
				replan()
				continue
			end
			if legs[leg].isJump and jumpedLeg ~= leg and flat(root - start).Magnitude < 2 + speed * lag then
				jumpedLeg = leg
				Scope.Task.spawn(pcall, Input.Tap, "Space")
			end
		end
		local way = flat(toward - root)
		if way.Magnitude < 0.05 then way = flat(thing.point() - root) end
		if way.Magnitude < 0.05 then stop(`it is right {if thing.point().Y > root.Y then "above" else "below"} here`) end
		way = way.Unit
		-- Against the edge and along it at once, so it is through as soon as it's past.
		if aside then way = (way + aside).Unit end

		if not legs and not floorUnder(root + way * 3, { own.character }) and own.humanoid.FloorMaterial ~= Enum.Material.Air then
			stop("no path leads there, and straight on is a drop")
		end

		local wanted = sectorOf(way, sector)
		if wanted ~= sector then
			local asked = os.clock()
			sector = wanted
			keys.Set(KEYS[wanted])
			lag = math.clamp(os.clock() - asked, 1 / 60, 0.25)
		else
			task.wait()
		end

		root = own.root.Position
		framesStill += 1
		local remains = length(root)
		if remains < least - MOVED_ON or math.abs(root.Y - seenAt.Y) > 1 then
			least = math.min(least, remains)
			movedAt, framesStill, seenAt, aside = os.clock(), 0, root, nil
			if flat(root - triedAt).Magnitude > PAST_IT then tries = 0 end
		elseif os.clock() - movedAt > STUCK_SECONDS and framesStill > STUCK_FRAMES then
			tries += 1
			movedAt, framesStill, triedAt = os.clock(), 0, root
			local blocker = inFront(own, way)
			aside = if tries == 1 then clearSide(own, way) else nil
			if tries == 1 and (aside or canJump(own.humanoid)) then
				if not aside then Scope.Task.spawn(pcall, Input.Tap, "Space") end
			elseif tries == 2 and plans < MOST_PLANS then
				local count = tries
				replan()
				tries = count
			elseif tries >= 2 then
				local reason = if blocker then Thing.Blocker(blocker)
					elseif own.humanoid.MoveDirection.Magnitude < 0.1 then "the game doesn't take its movement keys now (a menu, a cutscene, or controls of its own)"
					elseif isDone then "its path ends here"
					else "something holds it that isn't in front of it"
				stop(if legs then reason else `{reason}, and no path leads round it`)
			end
		end
	end
end

return Walk
