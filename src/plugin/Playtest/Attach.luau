--!strict

-- How a playtest DataModel says which playtest it's in.
--
-- A test Gizmo started has the answer in its arguments. Only the server reads those reliably, so once
-- it's attached it leaves the answer where its clients can see it. A DataModel that knows nothing yet
-- connects anyway: the Gizmo server can tell a window's test from the process it runs in.

local ReplicatedStorage = game:GetService("ReplicatedStorage")
local RunService = game:GetService("RunService")
local StudioTestService = game:GetService("StudioTestService")

local Bridge = require(script.Parent.Parent.Bridge)

local ATTRIBUTE = "GizmoPlaytest"

local Attach = {}

local function fromArguments(): Bridge.Link?
	local ok, args = pcall(function()
		return (StudioTestService :: any):GetTestArgs()
	end)
	local link = if ok and type(args) == "table" then args.gizmo else nil
	return if type(link) == "table" then link else nil
end

local function fromServer(): Bridge.Link?
	local text = ReplicatedStorage:GetAttribute(ATTRIBUTE)
	if type(text) ~= "string" then
		return nil
	end
	local linkId, testId = string.match(text, "^(%S+) (%S+)$")
	return if linkId and testId then { linkId = linkId, testId = testId } else nil
end

local function publish(link: Bridge.Link)
	ReplicatedStorage:SetAttribute(ATTRIBUTE, `{link.linkId} {link.testId}`)
end

function Attach.Start(port: string, token: string)
	if RunService:IsServer() then
		Bridge.Connect(port, token, {
			role = "server",
			-- A test with no separate client DataModel answers as client 1 as well.
			alsoClient = RunService:IsClient(),
			claim = fromArguments,
			onLinked = publish,
		})
	else
		Bridge.Connect(port, token, { role = "client", claim = fromServer })
	end
end

return Attach
