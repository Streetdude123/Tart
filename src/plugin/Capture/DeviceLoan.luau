--!strict

-- Shows a job on other devices, then puts back the one chosen before. A solo test leaves its choice in the edit session,
-- and a client that dies in the middle can't undo it, so the edit session watches and does.

local RunService = game:GetService("RunService")

local Bridge = require(script.Parent.Parent.Bridge)
local Deadline = require(script.Parent.Parent.Exec.Deadline)
local Device = require(script.Parent.Device)
local Loans = require(script.Parent.Parent.Playtest.Loans)
local Scope = require(script.Parent.Parent.Exec.Scope)

-- For two devices of one size.
local RESIZE_TIMEOUT = 1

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

local function isUpright(device: Device.Chosen): boolean
	return device.id ~= "default" and device.orientation == Enum.ScreenOrientation.Portrait
end

function DeviceLoan.With(job: (use: (chosen: Device.Chosen) -> ()) -> ())
	local isTest = RunService:IsRunning()
	local putBack, shown = Device.Keep()
	local sizeBefore = viewSize()
	local undos: { () -> () } = {}
	local isSwitching = false
	local watched = Deadline.Gate()
	-- Outside the call's scope, since a cancelled call still has to be heard.
	task.spawn(function()
		if isTest then Bridge.Invoke("peer", { action = "watch device" }) end
		watched.Open()
	end)

	local function use(chosen: Device.Chosen)
		if chosen.id == shown.id and isUpright(chosen) == isUpright(shown) then return end
		if not watched.Wait(Scope.Deadline()) then error(`stopped {Deadline.Spent(Scope.Deadline())}`, 0) end
		local size = viewSize()
		isSwitching = true
		table.insert(undos, Device.Use(chosen))
		isSwitching = false
		shown = chosen
		-- It has the size of how the device was last turned for a moment.
		awaitSize(function(now)
			return now ~= size and (chosen.id == "default" or (now.Y > now.X) == isUpright(chosen))
		end)
	end
	local giveBack = Scope.Owe(function()
		for index = #undos, 1, -1 do
			undos[index]()
		end
		if isSwitching then putBack() end
		if isSwitching or #undos > 0 then
			awaitSize(function(now)
				return now == sizeBefore
			end)
		end
		if isTest then task.spawn(Bridge.Invoke, "peer", { action = "device is back" }) end
	end)
	local ok, problem = pcall(job, use)
	giveBack()
	if not ok then error(problem, 0) end
end

local owed: (() -> ())? = nil

function DeviceLoan.Watch()
	local putBack = Device.Keep()
	-- The end of a test that was started on a device undoes that, and so this too.
	if Loans.Has("device") then return end
	owed = putBack
	Loans.Undo("device", putBack)
	task.spawn(function()
		local studio: any = game:GetService("StudioTestService" :: any)
		while Loans.Has("device") and not studio.EditModeActive do
			task.wait()
		end
		-- Nobody else does at the end of a test that a person started.
		Loans.Return("device")
	end)
end

function DeviceLoan.Returned()
	if owed then Loans.Forget("device", owed) end
	owed = nil
end

return DeviceLoan
