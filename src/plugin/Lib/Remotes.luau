--!strict

-- Watches remote traffic, so "what is this thing actually sending" stops being a guess.
--
-- Connecting a second listener to OnServerEvent doesn't disturb the first, so watching a RemoteEvent
-- is free and can't break the game. A RemoteFunction can't be watched: it has one callback, and the
-- engine lets nobody read it back, so a hook would replace the game's handler instead of wrapping it.

local RunService = game:GetService("RunService")

local Handover = require(script.Parent.Handover)
local Path = require(script.Parent.Parent.Path)
local Serialize = require(script.Parent.Parent.Exec.Serialize)

local Remotes = {}

export type Call = {
	remote: string,
	direction: string,
	from: string?,
	at: number,
	args: string,
	-- The arguments themselves, as they were when they arrived.
	captured: Handover.Packed,
}

local MAX_CALLS = 500
local MAX_UNWATCHABLE_SHOWN = 5

local calls: { Call } = {}
local connections: { RBXScriptConnection } = {}
local watched: { [Instance]: boolean } = {}
local unwatchable: { string } = {}

local function record(remote: Instance, direction: string, from: string?, args: Handover.Packed)
	if #calls >= MAX_CALLS then
		return
	end
	table.insert(calls, {
		remote = remote:GetFullName(),
		direction = direction,
		from = from,
		at = os.clock(),
		args = Serialize.Render(args),
		captured = Handover.Keep(args),
	})
end

local function watchEvent(remote: RemoteEvent | UnreliableRemoteEvent)
	if RunService:IsServer() then
		table.insert(
			connections,
			(remote :: any).OnServerEvent:Connect(function(player: Player, ...)
				record(remote, "client to server", player.Name, table.pack(...))
			end)
		)
		return
	end
	table.insert(
		connections,
		(remote :: any).OnClientEvent:Connect(function(...)
			record(remote, "server to client", nil, table.pack(...))
		end)
	)
end

-- Returns nil once the remote is being watched, or why it can't be.
function Remotes.Watch(remote: Instance): string?
	if watched[remote] then
		return nil
	end
	if Handover.IsOurs(remote) then
		return `{remote:GetFullName()} is Gizmo's own`
	end
	if remote:IsA("RemoteEvent") or remote:IsA("UnreliableRemoteEvent") then
		watched[remote] = true
		watchEvent(remote :: any)
		return nil
	end
	if remote:IsA("RemoteFunction") then
		local path = remote:GetFullName()
		if not table.find(unwatchable, path) then
			table.insert(unwatchable, path)
		end
		return `{path} is a RemoteFunction, whose callback can't be read, so its calls can't be watched`
	end
	return `{remote:GetFullName()} is a {remote.ClassName}, not a remote`
end

local function unwatchableNote(): string?
	if #unwatchable == 0 then
		return nil
	end
	local shown = table.concat(unwatchable, ", ", 1, math.min(#unwatchable, MAX_UNWATCHABLE_SHOWN))
	local rest = if #unwatchable > MAX_UNWATCHABLE_SHOWN then ` and {#unwatchable - MAX_UNWATCHABLE_SHOWN} more` else ""
	return `not watched, since RemoteFunction callbacks can't be read: {shown}{rest}`
end

-- Every remote under `root`, plus any added later, so a remote created after the watch started
-- still gets seen. Returns how many it watches and, in one line, the ones it can't.
function Remotes.WatchAll(root: Instance): (number, string?)
	local found = 0
	for _, descendant in root:GetDescendants() do
		if not Remotes.Watch(descendant) then
			found += 1
		end
	end
	table.insert(
		connections,
		root.DescendantAdded:Connect(function(descendant: Instance)
			Remotes.Watch(descendant)
		end)
	)
	return found, unwatchableNote()
end

function Remotes.Calls(): { Call }
	return calls
end

export type Shape = {
	remote: string,
	class: string,
	direction: string,
	calls: number,
	-- One word per argument position, from the most recent call.
	signature: { string },
	-- The most recent call's arguments, to read.
	args: string,
	-- Hands a client those same arguments. Exploit.FromTraffic breaks them in the ways that matter
	-- for the types they actually are.
	sample: Handover.Ticket?,
}

-- One word per argument, or for an instance which one it is.
local function describe(value: any): string
	return if typeof(value) == "Instance" then `{value.ClassName} {value:GetFullName()}` else typeof(value)
end

-- What the game's own traffic looks like: every remote seen, with a real set of arguments. JSON
-- safe on purpose -- write it to ctx from a server event and read it from a client event, and the
-- fuzzer stops guessing at shapes it could have just been told.
function Remotes.Shapes(): { Shape }
	local byRemote: { [string]: Shape } = {}
	local order: { string } = {}
	local latest: { [string]: Call } = {}

	for _, call in calls do
		local shape = byRemote[call.remote]
		if not shape then
			local instance = Path.Resolve(call.remote)
			shape = {
				remote = call.remote,
				class = if instance then instance.ClassName else "unknown",
				direction = call.direction,
				calls = 0,
				signature = {},
				args = "",
				sample = nil,
			}
			byRemote[call.remote] = shape
			table.insert(order, call.remote)
		end

		shape.calls += 1
		-- Last call wins: a later one is likelier to be the interesting in-game case than the
		-- first, which is often an empty init ping.
		latest[call.remote] = call
	end

	local out: { Shape } = {}
	for _, name in order do
		local shape, call = byRemote[name], latest[name]
		shape.args = call.args
		for index = 1, call.captured.n do
			table.insert(shape.signature, describe(call.captured[index]))
		end
		-- Only the server hears what clients send, and only a client can send it again.
		shape.sample = if RunService:IsServer() then Handover.Offer(call.captured) else nil
		table.insert(out, shape)
	end
	return out
end

function Remotes.Report(): string
	local note = unwatchableNote()
	if #calls == 0 then
		return if note then `no remote traffic seen\n{note}` else "no remote traffic seen"
	end

	local counts: { [string]: number } = {}
	local order: { string } = {}
	for _, call in calls do
		local key = `{call.remote} ({call.direction})`
		if not counts[key] then
			table.insert(order, key)
		end
		counts[key] = (counts[key] or 0) + 1
	end

	local lines = { `{#calls} call(s) across {#order} remote(s):` }
	for _, key in order do
		table.insert(lines, `  {counts[key]}x {key}`)
	end
	table.insert(lines, "")
	table.insert(lines, "most recent:")
	for index = math.max(#calls - 9, 1), #calls do
		local call = calls[index]
		local who = if call.from then ` from {call.from}` else ""
		table.insert(lines, `  {call.remote}{who} {call.args}`)
	end
	if note then
		table.insert(lines, note)
	end
	return table.concat(lines, "\n")
end

function Remotes.Stop()
	for _, connection in connections do
		connection:Disconnect()
	end
	table.clear(connections)
	table.clear(watched)
end

function Remotes.Clear()
	table.clear(calls)
	table.clear(unwatchable)
end

return Remotes
