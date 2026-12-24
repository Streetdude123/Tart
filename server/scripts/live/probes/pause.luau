-- Pauses this DataModel, or lets it go on, and says whether it runs now.
local RunService = game:GetService("RunService")
if ARGS.pause then
	RunService:Pause()
else
	RunService:Run()
end
return RunService:IsRunning()
