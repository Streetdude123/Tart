-- Has the fixture fail as ARGS.kind says, through the plugin's own handling.
local RunService = game:GetService("RunService")
RunService:SetAttribute("LiveCrash", nil)
task.wait(0.1)
local before, during, after = {}, {}, {}
local function frames(into: { number }, count: number)
	for _ = 1, count do
		table.insert(into, RunService.Heartbeat:Wait())
	end
	table.sort(into)
	return into[#into // 2 + 1] * 1000
end
local calm = frames(before, 30)
RunService:SetAttribute("LiveCrash", ARGS.kind)
return { calmMs = calm, firstMs = frames(during, 20), laterMs = frames(after, 60) }
