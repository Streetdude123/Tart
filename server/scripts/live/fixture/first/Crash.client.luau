--!strict

-- server/Crash.server.luau for a client. One that joins late also fails before its plugin can load.
local RunService = game:GetService("RunService")

local function hurt(target: any, hp: number): (number, string, string)
	local who = "bob"
	local apiToken = "fixture0123456789abcdefghij"
	local left = hp - target.Damage.Value
	return left, who, apiToken
end

local function fail(kind: string)
	if kind == "nil" then
		hurt({ Name = "Bob" }, 7)
	elseif kind == "raise" then
		local hp = 7
		error(`[fixture] crash raised at {hp}`)
	elseif kind == "caught" then
		pcall(hurt, { Name = "Bob" }, 7)
	end
end

RunService:GetAttributeChangedSignal("LiveCrash"):Connect(function()
	local kind = RunService:GetAttribute("LiveCrash")
	if kind == "spam" then
		local beats = 0
		local beat: RBXScriptConnection
		beat = RunService.Heartbeat:Connect(function()
			beats += 1
			if beats == 120 then beat:Disconnect() end
			fail("nil")
		end)
	elseif type(kind) == "string" then
		fail(kind)
	end
end)

if not game:IsLoaded() then game.Loaded:Wait() end
if workspace:GetAttribute("LiveCrashJoiners") then fail("raise") end
