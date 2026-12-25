-- Has the fixture fail, through the plugin's own handling.
local RunService = game:GetService("RunService")
RunService:SetAttribute("LiveCrash", nil)
task.wait()
local hasFailed = false
local heard = game:GetService("LogService").MessageOut:Connect(function(message)
	hasFailed = hasFailed or string.find(message, "Crash:", 1, true) ~= nil
end)
RunService:SetAttribute("LiveCrash", true)
local deadline = os.clock() + 5
while not hasFailed and os.clock() < deadline do
	task.wait()
end
heard:Disconnect()
-- Its line reaches the plugin's log no later than this.
task.wait()
