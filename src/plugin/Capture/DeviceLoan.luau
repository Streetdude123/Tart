--!strict

-- Shows a job on other devices, then puts back the one chosen before. A solo test leaves its choice in the edit session,
-- and a client that dies in the middle can't undo it, so the edit session watches and does.

local RunService = game:GetService("RunService")

local Bridge = require(script.Parent.Parent.Bridge)
local Deadline = require(script.Parent.Parent.Exec.Deadline)
local Device = require(script.Parent.Device)
local Scope = require(script.Parent.Parent.Exec.Scope)

local DeviceLoan = {}

-- On the edit session: what to put back when the test ends.
local owed: Device.Chosen? = nil

function DeviceLoan.With(job: (use: (chosen: Device.Chosen) -> ()) -> ())
	local isTest = RunService:IsRunning()
	local before = Device.Now()
	local shown = before
	local watched = Deadline.Gate()
	-- Outside the call's scope, since a cancelled call still has to be heard.
	task.spawn(function()
		if isTest then Bridge.Invoke("peer", { action = "watch device" }) end
		watched.Open()
	end)

	local function use(chosen: Device.Chosen)
		if chosen.id == shown.id and (chosen.id == "default" or chosen.orientation == shown.orientation) then return end
		if not watched.Wait(Scope.Deadline()) then error(`stopped {Deadline.Spent(Scope.Deadline())}`, 0) end
		shown = chosen
		Device.Use(chosen)
	end
	local giveBack = Scope.Owe(function()
		use(before)
		if isTest then task.spawn(Bridge.Invoke, "peer", { action = "device is back" }) end
	end)
	local ok, problem = pcall(job, use)
	giveBack()
	if not ok then error(problem, 0) end
end

function DeviceLoan.Watch()
	local before = Device.Now()
	owed = before
	task.spawn(function()
		local studio: any = game:GetService("StudioTestService" :: any)
		while owed == before and not studio.EditModeActive do
			task.wait()
		end
		if owed ~= before then return end
		owed = nil
		Device.Use(before)
	end)
end

function DeviceLoan.Returned()
	owed = nil
end

return DeviceLoan
