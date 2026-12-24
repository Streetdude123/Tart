--!strict

local RunService = game:GetService("RunService")
-- Attributes on RunService don't replicate, so each side keeps its own marks.
if RunService:GetAttribute("LiveGameAt") == nil then
	RunService:SetAttribute("LiveSawPlugin", RunService:GetAttribute("LivePluginAt") ~= nil)
	RunService:SetAttribute("LiveGameAt", os.clock())
end

local HttpService = game:GetService("HttpService")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local State = require(script.Parent.State)

local Remotes = ReplicatedStorage.Remotes

local function answerNamed(_: Player, value: number): number
	return value * 2
end

Remotes.Named.OnServerInvoke = answerNamed
Remotes.Anonymous.OnServerInvoke = function(_: Player, text: string): number
	return #text
end

State.token = HttpService:GenerateGUID(false)
print(`[fixture] token {State.token}`)

while true do
	task.wait(0.1)
	State.ticks += 1
end
