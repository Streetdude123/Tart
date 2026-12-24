--!strict

-- Whichever server script runs first leaves the mark.
local RunService = game:GetService("RunService")
if RunService:GetAttribute("LiveGameAt") == nil then
	RunService:SetAttribute("LiveSawPlugin", RunService:GetAttribute("LivePluginAt") ~= nil)
	RunService:SetAttribute("LiveGameAt", os.clock())
end

local function fail()
	error("[fixture] noisy failed")
end

print("[fixture] noisy printed")
fail()
