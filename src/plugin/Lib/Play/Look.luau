--!strict

-- Turns the view to something with the mouse, as a player does, so a camera that wouldn't let a player doesn't let this.

local Input = require(script.Parent.Parent.Input)
local Thing = require(script.Parent.Thing)

type Thing = Thing.Thing

-- Degrees per pixel of the default camera. What a game's own camera does is measured from the first turn on.
local YAW_PER_PIXEL, PITCH_PER_PIXEL = 0.5, -0.385
local CLOSE_DEGREES = 1.5
local LARGEST_TURN = 150
-- Until it is known how far a pixel turns, or a game with a quick mouse would go past half a circle unseen.
local FIRST_TURN = 30
local MOST_TURNS = 10
-- Less than this isn't enough to measure a turn by.
local MEASURED_DEGREES = 3
-- Further from the edge than this, nobody would call it off screen.
local EDGE = 0.04

local Look = {}

local function angles(direction: Vector3): (number, number)
	return math.deg(math.atan2(direction.X, -direction.Z)), math.deg(math.asin(math.clamp(direction.Unit.Y, -1, 1)))
end

local function wrapped(degrees: number): number
	return (degrees + 180) % 360 - 180
end

-- In third person the view turns about the character, so what has to line up is the character and the target.
local function pivot(camera: Camera): Vector3
	local from, look = camera.CFrame.Position, camera.CFrame.LookVector
	local toFocus = camera.Focus.Position - from
	local along = toFocus:Dot(look)
	return if along > 1 and (toFocus - look * along).Magnitude < 0.5 then camera.Focus.Position else from
end

function Look.IsOnScreen(point: Vector3): boolean
	local camera: any = workspace.CurrentCamera
	local at = camera:WorldToViewportPoint(point)
	local size = camera.ViewportSize
	return at.Z > 0 and at.X > size.X * EDGE and at.X < size.X * (1 - EDGE) and at.Y > size.Y * EDGE and at.Y < size.Y * (1 - EDGE)
end

-- Raises why when the view can't be turned to it.
function Look.At(thing: Thing)
	local hasTurned = false
	local turns = 0
	local yawGain, pitchGain = YAW_PER_PIXEL, PITCH_PER_PIXEL
	local last: { yaw: number, pitch: number, move: Vector2, off: number }? = nil

	Input.Turn(function(): Vector2?
		local camera: any = workspace.CurrentCamera
		local yaw, pitch = angles(camera.CFrame.LookVector)
		local way = thing.point() - pivot(camera)
		if way.Magnitude < 0.1 then return nil end
		local wantedYaw, wantedPitch = angles(way)
		local offYaw, offPitch = wrapped(wantedYaw - yaw), wantedPitch - pitch
		local off = math.max(math.abs(offYaw), math.abs(offPitch))
		if last then
			local byYaw, byPitch = wrapped(yaw - last.yaw), pitch - last.pitch
			hasTurned = hasTurned or math.abs(byYaw) > 0.1 or math.abs(byPitch) > 0.1
			if math.abs(byYaw) > MEASURED_DEGREES and last.move.X ~= 0 then yawGain = byYaw / last.move.X end
			if math.abs(byPitch) > MEASURED_DEGREES and last.move.Y ~= 0 then pitchGain = byPitch / last.move.Y end
			-- As far as it goes: a camera has its limits up and down.
			if turns >= 3 and off > last.off * 0.9 then return nil end
		end
		if off < CLOSE_DEGREES or turns >= MOST_TURNS then return nil end
		turns += 1
		local most = if turns == 1 then FIRST_TURN else LARGEST_TURN
		local move = Vector2.new(math.clamp(offYaw, -most, most) / yawGain, math.clamp(offPitch, -most, most) / pitchGain)
		move = Vector2.new(math.round(move.X), math.round(move.Y))
		if move == Vector2.zero then return nil end
		last = { yaw = yaw, pitch = pitch, move = move, off = off }
		return move
	end)

	if Look.IsOnScreen(thing.point()) then return end
	if turns > 0 and not hasTurned then
		error(`the view didn't turn with the mouse, so {thing.name} stays off screen: this game holds its camera (CameraType {(workspace.CurrentCamera :: any).CameraType.Name})`, 0)
	end
	error(`the view turned as far as it goes, and {thing.name} is still off screen`, 0)
end

return Look
