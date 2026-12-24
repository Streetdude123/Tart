-- Has the fixture fail, through the plugin's own handling.
local RunService = game:GetService("RunService")
RunService:SetAttribute("LiveCrash", nil)
task.wait(0.5)
RunService:SetAttribute("LiveCrash", true)
task.wait(0.5)
