--!strict

local ReplicatedStorage = game:GetService("ReplicatedStorage")

local Analytics = require(script.Parent.Analytics)

local random = Random.new()
local ROPES = { "hemp", "sisal", "cotton", "jute", "nylon" }
local WINDS = { "north", "south", "east", "west" }
local pages = {
	Tides = `High water at {random:NextInteger(10, 23)}:{random:NextInteger(10, 59)}`,
	Crew = `{random:NextInteger(5, 48)} hands on the books`,
	Cargo = `{random:NextInteger(100, 999)} bales of {ROPES[random:NextInteger(1, #ROPES)]}`,
	Weather = `Force {random:NextInteger(2, 11)} from the {WINDS[random:NextInteger(1, #WINDS)]}`,
}

local page = ReplicatedStorage:WaitForChild("Remotes"):WaitForChild("LogPage") :: RemoteFunction
local reopened = ReplicatedStorage:WaitForChild("Remotes"):WaitForChild("LogReopened") :: RemoteEvent
type Read = { [string]: boolean }
local clicked: { [Player]: Read } = {}

page.OnServerInvoke = function(player: Player, name: unknown, how: unknown): string?
	local text = (pages :: any)[name]
	if not text then return nil end
	local own = clicked[player] or {}
	clicked[player] = own
	if how == "MouseButton1" or how == "Touch" then own[name :: string] = true end
	return text
end
reopened.OnServerEvent:Connect(function(player: Player, was: any, now: any)
	if type(was) ~= "table" or type(now) ~= "table" then return end
	local own = clicked[player] or {}
	Analytics.send("logbook", {
		tides = pages.Tides, crew = pages.Crew, cargo = pages.Cargo, weather = pages.Weather,
		wasTab = was.tab, wasWatch = was.watch, tab = now.tab, watch = now.watch,
		real = was.how == "MouseButton1" and own.Tides and own.Crew and own.Cargo and own.Weather or false,
	})
end)
