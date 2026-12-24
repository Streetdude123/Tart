--!strict

local RunService = game:GetService("RunService")
RunService:SetAttribute("LiveSawPlugin", RunService:GetAttribute("LivePluginAt") ~= nil)
RunService:SetAttribute("LiveGameAt", os.clock())
