--!strict

-- Gives a client the very values the server holds, such as what a player really sent. The engine carries them,
-- so whatever a remote can carry arrives as it was; only a ticket for them goes through ctx.

local HttpService = game:GetService("HttpService")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local PREFIX = "GizmoHandover "
local MAX_OFFERS = 500
local ARRIVAL_SECONDS = 5

local Handover = {}

export type Packed = { [number]: any, n: number }
export type Ticket = { handover: string, id: number }

local offers: { [number]: Packed } = {}
local offered = 0
local counter: RemoteFunction? = nil

-- The remote is Gizmo's own, so sweeps over the game's remotes leave it out.
function Handover.IsOurs(instance: Instance): boolean
	return string.sub(instance.Name, 1, #PREFIX) == PREFIX
end

local function open(): RemoteFunction
	if counter then return counter end
	local created = Instance.new("RemoteFunction")
	created.Name = PREFIX .. HttpService:GenerateGUID(false)
	created.OnServerInvoke = function(_: Player, id: any): ...any
		local args: Packed? = offers[id]
		if not args then return nil end
		return args.n, table.unpack(args, 1, args.n)
	end
	created.Parent = ReplicatedStorage
	counter = created
	return created
end

-- Server side. The ticket is good until 500 newer ones have been written.
function Handover.Offer(args: Packed): Ticket
	offered += 1
	offers[offered] = args
	offers[offered - MAX_OFFERS] = nil
	return { handover = open().Name, id = offered }
end

-- Client side. A plain list is its own values, so arguments written by hand work too.
function Handover.Take(ticket: any): (Packed?, string?)
	if type(ticket) ~= "table" then return nil, `expected a list of arguments, got {typeof(ticket)}` end
	if not ticket.handover then
		local list: any = table.clone(ticket)
		list.n = ticket.n or #ticket
		return list, nil
	end
	local remote: Instance? = ReplicatedStorage:WaitForChild(ticket.handover, ARRIVAL_SECONDS)
	if not remote then return nil, "the server that captured these arguments is gone; capture them again" end
	local reply = table.pack((remote :: RemoteFunction):InvokeServer(ticket.id))
	local count: number? = reply[1]
	if not count then return nil, "these arguments are no longer held; capture them again" end
	local args: any = table.move(reply, 2, count + 1, 1, {})
	args.n = count
	return args, nil
end

-- A copy the game can't change afterwards: a handler is free to edit the table it was given.
function Handover.Keep(args: Packed): Packed
	local copies: { [any]: any } = {}
	local function copy(value: any): any
		if type(value) ~= "table" then return value end
		if copies[value] then return copies[value] end
		local out: { [any]: any } = {}
		copies[value] = out
		for key, item in value do
			out[key] = copy(item)
		end
		return out
	end
	return copy(args)
end

return Handover
