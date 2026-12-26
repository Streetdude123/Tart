--!strict

-- Shares one camera between a capture and the running game. The game's scripts get their own values
-- back before each time they run, so smoothing carries on from where it was and nothing has to be
-- guessed at the end. Engine-free, spec'd in tests/; View wires it to the render step.

export type Pose = { [string]: any }

export type CameraHold = {
	-- Points the camera, now and after every Take.
	Aim: (pose: Pose) -> (),
	-- Puts the pose on, remembering what the game had.
	Take: () -> (),
	-- Gives the game its values back, unless it has already written newer ones.
	Lend: () -> (),
	-- Call when a property changes: a write that lands while the pose is on is kept for later.
	Changed: (property: string) -> (),
	Release: () -> (),
}

local CameraHold = {}

-- `properties` is the order they are written in, both ways. `isEngines` tells a value that the engine set because of the
-- pose from a write of the game's.
function CameraHold.new(
	camera: any,
	properties: { string },
	isEngines: ((property: string, value: any, pose: Pose) -> boolean)?
): CameraHold
	local target: Pose? = nil
	local own: Pose = {}
	local posed: Pose = {}
	local held = false
	local writing = false

	local function isPosed(property: string): boolean
		local value = camera[property]
		return value == posed[property] or isEngines ~= nil and isEngines(property, value, posed)
	end

	local function write(property: string, value: any)
		writing = true
		camera[property] = value
		writing = false
		-- Read back, because the engine rounds and clamps what it stores.
		posed[property] = camera[property]
	end

	local self = {}

	function self.Take()
		if not target or held then
			return
		end
		held = true
		for _, property in properties do
			own[property] = camera[property]
		end
		for _, property in properties do
			local value = target[property]
			write(property, if value == nil then own[property] else value)
		end
	end

	function self.Lend()
		if not held then
			return
		end
		held = false
		for _, property in properties do
			if isPosed(property) then
				camera[property] = own[property]
			end
		end
	end

	function self.Changed(property: string)
		if not held or writing or isPosed(property) then
			return
		end
		own[property] = camera[property]
		local value = (target :: Pose)[property]
		if value ~= nil then
			write(property, value)
		end
	end

	function self.Aim(pose: Pose)
		self.Lend()
		target = pose
		self.Take()
	end

	function self.Release()
		self.Lend()
		target = nil
	end

	return self
end

return CameraHold
