--!strict

-- What a playtest is played under: another device, a slow network. A solo test shares Studio's process and so its settings
-- with the edit session. In a multiplayer test every client has its own, which takes nothing over from edit.

local Bridge = require(script.Parent.Parent.Bridge)
local Device = require(script.Parent.Parent.Capture.Device)
local Loans = require(script.Parent.Loans)

export type Wanted = { lag: number?, device: string? }

local Conditions = {}

local function network(): any
	return (settings() :: any):GetService("NetworkSettings")
end

local function setDelay(inbound: number, outbound: number)
	local service = network()
	service.InboundNetworkMinDelayMs = inbound
	service.OutboundNetworkMinDelayMs = outbound
end

Loans.Define("lag", function(was: any)
	setDelay(was.inbound, was.outbound)
end)
Loans.Define("device", Device.Use, true)

-- In this process. Says why when it can't.
function Conditions.Set(wanted: Wanted): string?
	if wanted.device then
		local device, problem = Device.Named(wanted.device)
		if not device then return problem end
		local isSet, why = pcall(Device.Use, device)
		if not isSet then return `Studio can't show {wanted.device}: {why}` end
	end
	if wanted.lag then
		local isSet, why = pcall(setDelay, wanted.lag / 2, wanted.lag / 2)
		if not isSet then return `Studio can't add lag: {why}` end
	end
	return nil
end

local function setInClients(players: number, wanted: Wanted): string?
	local left, problem = players, nil :: string?
	local waiting = coroutine.running()
	for player = 1, players do
		task.spawn(function()
			local reached, result = Bridge.Invoke("peer", { action = "conditions", context = "client", player = player, lag = wanted.lag, device = wanted.device })
			if not reached or result.isError then problem = if reached then result.content[1].text else tostring(result) end
			left -= 1
			if left == 0 and coroutine.status(waiting) == "suspended" then task.spawn(waiting) end
		end)
	end
	if left > 0 then coroutine.yield() end
	return problem
end

-- Before the test starts, since a game may ask once, in its first line, whether there is a touch screen.
function Conditions.Before(players: number, wanted: Wanted): string?
	if not wanted.device then return nil end
	if players > 1 then return select(2, Device.Named(wanted.device)) end
	local now = Device.Now()
	Loans.Take("device", now)
	return Conditions.Set({ device = wanted.device })
end

-- Once everyone is in: joining over a slow network would only take longer.
function Conditions.After(players: number, wanted: Wanted): string?
	if not wanted.lag and (players == 1 or not wanted.device) then return nil end
	if wanted.lag then
		local service = network()
		local was = { inbound = service.InboundNetworkMinDelayMs, outbound = service.OutboundNetworkMinDelayMs }
		if not Loans.Take("lag", was) then return "lag can't be added safely" end
	end
	if players > 1 then return setInClients(players, wanted) end
	return Conditions.Set({ lag = wanted.lag })
end

return Conditions
