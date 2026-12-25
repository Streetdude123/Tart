--!strict

-- Shows a job on other devices, then puts back the one chosen before. A solo test leaves its choice in the edit session,
-- and a client that dies in the middle can't undo it, so the edit session holds what does.

local RunService = game:GetService("RunService")

local Bridge = require(script.Parent.Parent.Bridge)
local Deadline = require(script.Parent.Parent.Exec.Deadline)
local Device = require(script.Parent.Device)
local Loans = require(script.Parent.Parent.Playtest.Loans)
local Scope = require(script.Parent.Parent.Exec.Scope)

-- For two devices of one size.
local RESIZE_TIMEOUT = 1
local HELD = "device in a capture"

local DeviceLoan = {}

local function viewSize(): Vector2
	return (workspace.CurrentCamera :: Camera).ViewportSize
end

-- Not on the call's deadline: a cancelled call gives back the same view as any other.
local function awaitSize(isRight: (size: Vector2) -> boolean)
	local endsAt = os.clock() + RESIZE_TIMEOUT
	while not isRight(viewSize()) and os.clock() < endsAt do
		RunService.Heartbeat:Wait()
	end
end

function DeviceLoan.With(job: (use: (chosen: Device.Chosen) -> ()) -> ())
	local isTest = RunService:IsRunning()
	local sizeBefore = viewSize()
	local switch, goBack = Device.Borrow(function(way)
		if isTest then Bridge.Invoke("peer", { action = "hold device", way = way }) end
		if Deadline.Passed(Scope.Deadline()) then error(`stopped {Deadline.Spent(Scope.Deadline())}`, 0) end
	end)
	local giveBack = Scope.Owe(function()
		if not goBack() then return end
		awaitSize(function(now)
			return now == sizeBefore
		end)
		if isTest then task.spawn(Bridge.Invoke, "peer", { action = "hold device" }) end
	end)
	local ok, problem = pcall(job, function(chosen)
		local size = viewSize()
		if not switch(chosen) then return end
		-- It has the size of how the device was last turned for a moment.
		awaitSize(function(now)
			return now ~= size and (chosen.id == "default" or (now.Y > now.X) == Device.IsUpright(chosen))
		end)
	end)
	giveBack()
	if not ok then error(problem, 0) end
end

-- In the edit session: what puts the device back should the client die, or nothing once it has done so itself.
function DeviceLoan.Hold(way: { Device.Chosen }?)
	if not way then
		Loans.Forget(HELD)
		return
	end
	local isHeld = Loans.Has(HELD)
	-- A client of a multiplayer test has a device of its own.
	if not isHeld and Device.Now().id ~= way[#way].id then return end
	Loans.Undo(HELD, function()
		Device.Restore(way)
	end)
	if isHeld then return end
	task.spawn(function()
		local studio: any = game:GetService("StudioTestService" :: any)
		while Loans.Has(HELD) and not studio.EditModeActive do
			task.wait()
		end
		-- Nobody else does at the end of a test that a person started.
		Loans.Return(HELD)
	end)
end

return DeviceLoan
