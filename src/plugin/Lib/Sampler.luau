--!strict

-- Samples the running Luau with ScriptProfilerService, which names every function without changing a script
-- or restarting anything. It measures time, not calls; Lib/Samples.luau reads what it gives.

local HttpService = game:GetService("HttpService")
local Players = game:GetService("Players")
local RunService = game:GetService("RunService")

-- The game's side has Ask; the service answers only to the plugin.
local Host: any = require(script.Parent.Parent.Exec.Host)
local Samples = require(script.Parent.Samples)

-- The finer of the two its own profiler offers. It makes Luau read about a tenth slower, and at 1000 a function that
-- calls a remote in each frame was missed as often as not.
local FREQUENCY = 10000
local REPLY_SECONDS = 5

local Sampler = {}

local function ask(action: string, ...: any): (boolean, any)
	local service: any = nil
	local found, problem = pcall(function()
		service = game:GetService("ScriptProfilerService" :: any)
	end)
	if not found then return false, problem end
	if RunService:IsServer() then return pcall(service[`Server{action}`], service, ...) end
	return pcall(service[`Client{action}`], service, Players.LocalPlayer, ...)
end

-- Returns why not when this DataModel can't be sampled.
function Sampler.Start(): string?
	if Host.Ask then return Host.Ask("Sampler", "Start") end
	local ok, problem = ask("Start", FREQUENCY)
	return if ok then nil else tostring(problem)
end

function Sampler.Stop()
	if Host.Ask then return Host.Ask("Sampler", "Stop") end
	return ask("Stop")
end

-- Apart from Stop because the reply takes time in some frame, which shouldn't be one being measured.
function Sampler.Read(): Samples.Samples
	if Host.Ask then return Host.Ask("Sampler", "Read") end
	local service: any = game:GetService("ScriptProfilerService" :: any)
	local reply: string? = nil
	local connection = service.OnNewData:Connect(function(_: Player?, json: string)
		reply = json
	end)
	local asked, problem = ask("RequestData")
	local deadline = os.clock() + REPLY_SECONDS
	while asked and not reply and os.clock() < deadline do
		task.wait()
	end
	connection:Disconnect()
	if not asked then return Samples.Failed(tostring(problem)) end
	if not reply then return Samples.Failed(`the script profiler sent nothing within {REPLY_SECONDS}s`) end
	local decoded, profile = pcall(HttpService.JSONDecode, HttpService, reply)
	return if decoded then Samples.Read(profile, FREQUENCY) else Samples.Failed(tostring(profile))
end

return Sampler
