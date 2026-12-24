local RunService = game:GetService("RunService")
local deadline = os.clock() + 3
while RunService:GetAttribute("LiveGameAt") == nil and os.clock() < deadline do
	task.wait()
end
return {
	plugin = RunService:GetAttribute("LivePluginAt"),
	game = RunService:GetAttribute("LiveGameAt"),
	sawPlugin = RunService:GetAttribute("LiveSawPlugin"),
}
