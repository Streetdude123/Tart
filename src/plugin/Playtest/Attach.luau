--!strict

-- How a playtest DataModel finds its way to the Tart server: Studio links it to the window that spawned it, and that
-- window vouches for it.

local CoreGui = game:GetService("CoreGui")
local Players = game:GetService("Players")
local RunService = game:GetService("RunService")

local Bridge = require(script.Parent.Parent.Bridge)
local Links = require(script.Parent.Parent.Bridge.Links)
local Errors = require(script.Parent.Parent.Log.Errors)
local Link = require(script.Parent.Parent.Bridge.Transport.Link)

local NUMBER = "TartPlayer"

local Attach = {}

-- Studio gives a multiplayer test's players the UserIds -1, -2 and so on, and names them to match.
local function studioPlayer(): number
	local own = Players.LocalPlayer
	return if own and own.UserId < 0 then -own.UserId else 0
end

-- Kept in the DataModel, so a window whose own plugin was reloaded can be told.
local function numbered(given: number?)
	CoreGui:SetAttribute(NUMBER, given)
	Errors.Tell(Bridge.ReportErrors)
end

function Attach.Start()
	if not Links.supported then
		warn(`[Tart] this playtest isn't attached: {Links.OLD_STUDIO}.`)
		return
	end
	if not Links.CanReach("Edit") then
		warn("[Tart] no Studio window on this machine started this session, so Tart can't reach it.")
		return
	end
	local isServer = RunService:IsServer()
	-- A test with no separate client DataModel answers as client 1 as well.
	local alsoClient = isServer and RunService:IsClient()
	local function whoIs(): string
		local player = ` {CoreGui:GetAttribute(NUMBER) or 0} {studioPlayer()}`
		if not isServer then return player end
		return if alsoClient then player .. " server" else ""
	end
	Bridge.Join({
		role = if isServer then "server" else "client",
		transport = Link.For(whoIs),
		alsoClient = alsoClient,
		numbered = numbered,
	})
end

return Attach
