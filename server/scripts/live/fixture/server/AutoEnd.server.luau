--!strict

-- Ends a test that nobody can reach, for the check that takes the server away.
local seconds = workspace:GetAttribute("TartLiveEndsAfter") :: number?
if seconds then
	task.wait(seconds);
	(game:GetService("StudioTestService" :: any) :: any):EndTest("Tart live checks: over")
end
