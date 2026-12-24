--!strict

-- Waits for Studio to draw. Input reaches a game, and styles reach a GuiObject, once per drawn frame,
-- and a window in the background draws only about every fourth Heartbeat.

local RunService = game:GetService("RunService")

local Deadline = require(script.Parent.Deadline)
local Scope = require(script.Parent.Scope)

local FRAME_TIMEOUT = 5

local Drawn = {}

Drawn.FROZEN = "Studio isn't drawing (is the display off?), so there is nothing to capture, and clicks and touches reach nothing. Retrying won't "
	.. "help: ask the user to wake the screen or click inside the 3D view, or to save and restart Studio if it stays so. run_luau still works."

-- RenderStepped never fires while the view is frozen, so the deadline runs on Heartbeat, which does.
function Drawn.Frames(count: number?, seconds: number?): boolean
	-- A playtest's server never draws, and connecting to RenderStepped there raises no error.
	if not RunService:IsClient() then return false end
	local wanted = count or 1
	local drawn: number = 0
	local connection: RBXScriptConnection = RunService.RenderStepped:Connect(function(): ()
		drawn += 1
	end)
	-- A run can be stopped in the middle of this.
	local stop = Scope.Owe(function()
		connection:Disconnect()
	end)
	local deadline = Deadline.Within(Scope.Deadline(), seconds or FRAME_TIMEOUT)
	while drawn < wanted and not Deadline.Passed(deadline) do
		RunService.Heartbeat:Wait()
	end
	stop()
	return drawn >= wanted
end

return Drawn
