--!strict

-- Names what fills the network: which remotes arrive here, and in the server, which changes go out to every player. Roblox
-- counts only the total. Sizes are what others measured, https://github.com/Pyseph/RemotePacketSizeCounter, and close
-- enough to rank by.

local RunService = game:GetService("RunService")

local Blame = require(script.Parent.Blame)
local Scope = require(script.Parent.Parent.Exec.Scope)
local Verdict = require(script.Parent.Verdict)

export type Heard = {
	-- What arrived here by remotes, worst first.
	heard: { Verdict.Culprit },
	heardKb: number,
	-- In how many frames a second the first of `heard` arrived.
	heardPace: number,
	-- What the server's scripts changed, which every player is sent.
	changes: { Verdict.Culprit },
	jerky: { Verdict.Culprit },
	note: string?,
}

local KB = 1024
local CALL_BYTES = 9
-- Measured in Studio 0.751 by changing 300 to 500 parts each frame.
local CHANGE_BYTES: { [string]: number } = { CFrame = 36 }
local OTHER_CHANGE_BYTES = 16
local NEW_BYTES = 60
local BYTES: { [string]: number } = {
	["nil"] = 1, boolean = 2, number = 9, Vector3 = 13, Vector2 = 9, Color3 = 13, CFrame = 20, EnumItem = 5, Instance = 5,
}
local OTHER_BYTES = 9
local DEEPEST = 8
-- These change along with CFrame or Color, which is what is sent.
local DERIVED: { [string]: boolean } = {
	Position = true, Orientation = true, Rotation = true, AssemblyCenterOfMass = true, BrickColor = true, DistributedGameTime = true,
}
-- Fewer than this is a door opening, not a motion.
local MOTION_RATE = 3
local MOST_NAMED = 2
local SERVER_ONLY: { [string]: boolean } = { ServerStorage = true, ServerScriptService = true }

local Traffic = {}

function Traffic.Size(value: any, depth: number?): number
	local kind = typeof(value)
	if kind == "string" then return #value + 2 end
	if kind == "buffer" then return buffer.len(value) + 2 end
	if kind ~= "table" then return BYTES[kind] or OTHER_BYTES end
	local size, deep = 2, depth or 0
	if deep > DEEPEST then return size end
	local isList = #value > 0
	for key, item in value do
		size += Traffic.Size(item, deep + 1) + (if isList then 0 else Traffic.Size(key, deep + 1))
	end
	return size
end

local function isSent(instance: Instance, homes: Blame.Homes): boolean
	local at: Instance? = instance
	while at do
		if SERVER_ONLY[at.ClassName] then return false end
		at = homes[at]
	end
	return true
end

type Row = { path: string, calls: number, bytes: number, frames: number, lastFrame: number, isWaiting: boolean }

local function hearRemotes(connections: { RBXScriptConnection }): { Row }
	local rows: { Row } = {}
	local isServer = RunService:IsServer()
	local isStarting = true
	for _, remote: any in game:QueryDescendants("RemoteEvent, UnreliableRemoteEvent") do
		local row = { path = remote:GetFullName(), calls = 0, bytes = 0, frames = 0, lastFrame = 0, isWaiting = false }
		table.insert(rows, row)
		local function count(...: any)
			-- What waited for a first listener comes at once.
			if isStarting then
				row.isWaiting = row.calls > 0
				row.calls += 1
				return
			end
			row.calls += 1
			row.bytes += CALL_BYTES
			if row.lastFrame ~= workspace.DistributedGameTime then
				row.lastFrame = workspace.DistributedGameTime
				row.frames += 1
			end
			for index = 1, select("#", ...) do
				row.bytes += Traffic.Size((select(index, ...)))
			end
		end
		table.insert(connections, if isServer
			then remote.OnServerEvent:Connect(function(_: Player, ...) count(...) end)
			else remote.OnClientEvent:Connect(count))
	end
	RunService.Heartbeat:Wait()
	isStarting = false
	for _, row in rows do
		row.calls = 0
	end
	return rows
end

type Costs = { [string]: { [Instance]: number } }

local function hearChanges(connections: { RBXScriptConnection }): (Costs, Blame.Homes)
	local changes: Costs = {}
	local homes: Blame.Homes = {}
	local function count(instance: Instance, what: string)
		local costs = changes[what] or {}
		changes[what] = costs
		if not homes[instance] then Blame.Remember(homes, instance) end
		costs[instance] = (costs[instance] or 0) + 1
	end
	table.insert(connections, (game :: any).ItemChanged:Connect(function(instance: Instance, property: string)
		if not DERIVED[property] then count(instance, property) end
	end))
	for _, root in { workspace, game:GetService("ReplicatedStorage"), game:GetService("Players") } :: { Instance } do
		table.insert(connections, root.DescendantAdded:Connect(function(new)
			if new.Parent then count(new.Parent, `new {new.ClassName}`) end
		end))
		-- ItemChanged doesn't tell of attributes.
		for _, instance in root:GetDescendants() do
			if next(instance:GetAttributes()) == nil then continue end
			table.insert(connections, instance.AttributeChanged:Connect(function(name)
				count(instance, `attribute {name}`)
			end))
		end
	end
	return changes, homes
end

local function culpritsOf(changes: Costs, homes: Blame.Homes, seconds: number): { Verdict.Culprit }
	local all: { Verdict.Culprit } = {}
	for what, costs in changes do
		local sent, count = {} :: { [Instance]: number }, 0
		for instance, times in costs do
			if not isSent(instance, homes) then continue end
			sent[instance] = times
			count += times
		end
		if count == 0 then continue end
		local isNew = string.find(what, "^new ") ~= nil
		local rate = count / seconds
		local kb = rate * (CHANGE_BYTES[what] or if isNew then NEW_BYTES else OTHER_CHANGE_BYTES) / KB
		for _, place in Blame.Places(sent, homes) do
			local times = `{Verdict.Count(rate * place.share)} times/s`
			local amount = if isNew then `{what} {times}` elseif what == "CFrame" then `moved {times}` else `{what} changed {times}`
			table.insert(all, { name = place.name, amount = amount, weight = kb * place.share })
		end
	end
	return all
end

local function jerkyOf(changes: Costs, seconds: number): { Verdict.Culprit }
	local moved: { [Instance]: number } = {}
	for instance, times in changes.CFrame or {} do
		if times / seconds >= MOTION_RATE and instance:IsA("BasePart") and instance:IsDescendantOf(workspace) then moved[instance] = times end
	end
	local jerky: { Verdict.Culprit } = {}
	for _, place in Blame.Places(moved) do
		table.insert(jerky, { name = place.name, amount = "", weight = place.share })
	end
	return jerky
end

local function noteOf(rows: { Row }): string?
	local waiting: { string } = {}
	for _, row in rows do
		if row.isWaiting then table.insert(waiting, row.path) end
	end
	if #waiting == 0 then return nil end
	table.sort(waiting)
	local more = if #waiting > MOST_NAMED then ` and {#waiting - MOST_NAMED} more` else ""
	return `took the events that waited for a listener on {table.concat(waiting, ", ", 1, math.min(#waiting, MOST_NAMED))}{more}`
end

-- Listens until the returned function is called.
function Traffic.Watch(): () -> Heard
	local connections: { RBXScriptConnection } = {}
	local stop = Scope.Owe(function()
		for _, connection in connections do
			connection:Disconnect()
		end
	end)
	local rows = hearRemotes(connections)
	local changes: Costs, homes: Blame.Homes = {}, {}
	if RunService:IsServer() then changes, homes = hearChanges(connections) end
	local startedAt = os.clock()
	return function()
		local took = os.clock() - startedAt
		stop()
		local heard: { Verdict.Culprit } = {}
		local heardKb = 0
		local most: Row? = nil
		for _, row in rows do
			if row.calls == 0 then continue end
			local kb = row.bytes / took / KB
			heardKb += kb
			if not most or row.bytes > most.bytes then most = row end
			table.insert(heard, {
				name = row.path,
				amount = `fired {Verdict.Count(row.calls / took)} times/s with about {Verdict.Count(row.bytes / row.calls)} bytes`,
				weight = kb,
			})
		end
		return {
			heard = Verdict.Worst(heard),
			heardKb = heardKb,
			heardPace = if most then most.frames / took else 0,
			changes = Verdict.Worst(culpritsOf(changes, homes, took)),
			jerky = jerkyOf(changes, took),
			note = noteOf(rows),
		}
	end
end

return Traffic
