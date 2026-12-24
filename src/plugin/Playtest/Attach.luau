--!strict

-- How a playtest DataModel finds its way to the Gizmo server, decided once as it starts.
--
-- Studio links it to the window that spawned it, and that window passes its messages on. A Studio from
-- before those links has each DataModel connect by itself and say which playtest it's in. A test Gizmo
-- started has the answer in its arguments. Only the server reads those reliably, so once it's attached
-- it leaves the answer where its clients can see it. A DataModel that knows nothing yet connects anyway:
-- the Gizmo server can tell a window's test from the process it runs in.

local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local RunService = game:GetService("RunService")
local StudioTestService = game:GetService("StudioTestService")

local Bridge = require(script.Parent.Parent.Bridge)
local Links = require(script.Parent.Parent.Bridge.Links)
local Http = require(script.Parent.Parent.Bridge.Transport.Http)
local Link = require(script.Parent.Parent.Bridge.Transport.Link)
local WebSocket = require(script.Parent.Parent.Bridge.Transport.WebSocket)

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

-- Studio gives a multiplayer test's players the UserIds -1, -2 and so on, and names them to match.
local function player(): number?
	local own = Players.LocalPlayer
	return if own and own.UserId < 0 then -own.UserId else nil
end

function Attach.Start(port: string, token: string?)
	local isServer = RunService:IsServer()
	local as: Bridge.Peer = {
		role = if isServer then "server" else "client",
		transport = if Links.supported then Link elseif isServer then Http else WebSocket,
		-- A test with no separate client DataModel answers as client 1 as well.
		alsoClient = isServer and RunService:IsClient(),
	}
	if Links.supported then
		if not Links.CanReach("Edit") then
			warn("[Gizmo] no Studio window on this machine started this session, so Gizmo can't reach it.")
			return
		end
		as.player = player
	elseif not token or token == "" then
		return
	else
		as.claim = if isServer then fromArguments else fromServer
		as.onLinked = if isServer then publish else nil
	end
	-- A linked DataModel needs no token: its window has shown one.
	Bridge.Connect(port, token or "", as)
end

return Attach
