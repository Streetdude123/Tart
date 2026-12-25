--!strict

-- How a playtest DataModel finds its way to the Tart server: Studio links it to the window that spawned it, and that
-- window vouches for it.

local CoreGui = game:GetService("CoreGui")
local HttpService = game:GetService("HttpService")
local Players = game:GetService("Players")
local RunService = game:GetService("RunService")
local TestService: any = game:GetService("TestService")

local Bridge = require(script.Parent.Parent.Bridge)
local Links = require(script.Parent.Parent.Bridge.Links)
local Errors = require(script.Parent.Parent.Log.Errors)
local Link = require(script.Parent.Parent.Bridge.Transport.Link)

local NUMBER = "TartPlayer"
local TEST = "TartTest"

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

-- Names the playtest this DataModel is part of. A test that Tart started was given its name by Session.Launch; for one that a
-- person started, its server makes one up. Its clients read it from an attribute, which they have from their first frame.
local function testName(isServer: boolean): string
	if not isServer then
		while not TestService:GetAttribute(TEST) do
			TestService:GetAttributeChangedSignal(TEST):Wait()
		end
		return TestService:GetAttribute(TEST)
	end
	-- What a reloaded plugin finds. A place file can hold the other one, saved from inside a test.
	local name: string? = CoreGui:GetAttribute(TEST)
	if not name then
		local given: any = (game:GetService("StudioTestService") :: any):GetTestArgs()
		name = if type(given) == "table" and type(given.tart) == "string" then given.tart else HttpService:GenerateGUID(false)
		CoreGui:SetAttribute(TEST, name)
	end
	TestService:SetAttribute(TEST, name)
	return name :: string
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
	local test = testName(isServer)
	local function whoIs(): (string, number?, number?)
		if isServer and not alsoClient then return test, nil, nil end
		return test, CoreGui:GetAttribute(NUMBER) :: number? or 0, studioPlayer()
	end
	Bridge.Join({
		role = if isServer then "server" else "client",
		transport = Link.For(whoIs),
		alsoClient = alsoClient,
		numbered = numbered,
	})
end

return Attach
