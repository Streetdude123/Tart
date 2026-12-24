--!strict

-- How a playtest DataModel finds its way to the Gizmo server: Studio links it to the window that spawned it, and that
-- window vouches for it.

local CoreGui = game:GetService("CoreGui")
local Players = game:GetService("Players")
local RunService = game:GetService("RunService")

local Bridge = require(script.Parent.Parent.Bridge)
local Links = require(script.Parent.Parent.Bridge.Links)
local Link = require(script.Parent.Parent.Bridge.Transport.Link)

local NUMBER = "GizmoPlayer"

local Attach = {}

-- Studio gives a multiplayer test's players the UserIds -1, -2 and so on, and names them to match.
local function studioPlayer(): number?
	local own = Players.LocalPlayer
	return if own and own.UserId < 0 then -own.UserId else nil
end

-- Kept in the DataModel, so it outlasts a reload of the plugin as well as the server that gave it.
local function player(): number?
	return CoreGui:GetAttribute(NUMBER)
end

local function numbered(given: number?)
	CoreGui:SetAttribute(NUMBER, given)
end

function Attach.Start()
	if not Links.supported then
		warn(`[Gizmo] this playtest isn't attached: {Links.OLD_STUDIO}.`)
		return
	end
	if not Links.CanReach("Edit") then
		warn("[Gizmo] no Studio window on this machine started this session, so Gizmo can't reach it.")
		return
	end
	local isServer = RunService:IsServer()
	Bridge.Join({
		role = if isServer then "server" else "client",
		transport = Link,
		-- A test with no separate client DataModel answers as client 1 as well.
		alsoClient = isServer and RunService:IsClient(),
		player = player,
		studioPlayer = studioPlayer,
		numbered = numbered,
	})
end

return Attach
