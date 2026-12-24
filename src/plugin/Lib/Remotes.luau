--!strict

-- Watches remote traffic, so "what is this thing actually sending" stops being a guess.
--
-- A second listener doesn't disturb the game's own, but a first one does: the engine holds a
-- RemoteEvent's messages until something connects, then delivers them to whatever that is. Nothing
-- says whether the game has connected yet, so what arrives as a watch starts is reported as at risk.
-- https://create.roblox.com/docs/scripting/events/remote
--
-- A RemoteFunction has one callback, which can be set but not read, so its calls only get here when
-- something in front of the game's handler passes them to Remotes.Record.

local RunService = game:GetService("RunService")

local Handover = require(script.Parent.Handover)
local Path = require(script.Parent.Parent.Path)
local Failure = require(script.Parent.Parent.Exec.Failure)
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
	-- What a RemoteFunction's handler gave back, and how long it took in seconds.
	results: string?,
	error: string?,
	duration: number?,
}

export type Outcome = { results: Handover.Packed?, error: any, duration: number? }

type Watch = {
	path: string,
	-- None for a RemoteFunction, which is only remembered so it can be named.
	listener: RBXScriptConnection?,
	destroying: RBXScriptConnection,
	-- Messages that came in as the watch started, which the game may never get.
	taken: number,
}

local MAX_CALLS = 500
local MAX_NAMED = 5

-- A ring: call n sits at n modulo MAX_CALLS, so the newest are always here.
local calls: { Call } = {}
local seen = 0
local watches: { [Instance]: Watch } = {}
local roots: { [Instance]: { RBXScriptConnection } } = {}
-- RemoteFunctions whose calls reach Remotes.Record. Outlives a watch, as the interception does.
local intercepted: { [Instance]: RBXScriptConnection } = {}
-- What the notes said when the last watch stopped.
local stoppedNotes: string? = nil

-- Tells the notes that `remote`'s calls are being passed to Remotes.Record.
function Remotes.Intercepted(remote: Instance)
	if intercepted[remote] then
		return
	end
	intercepted[remote] = remote.Destroying:Connect(function()
		intercepted[remote]:Disconnect()
		intercepted[remote] = nil
	end)
end

-- Adds one call heard by something else. `args` and `outcome.results` are table.pack'd.
function Remotes.Record(remote: Instance, direction: string, from: string?, args: Handover.Packed, outcome: Outcome?)
	if remote:IsA("RemoteFunction") then
		Remotes.Intercepted(remote)
	end
	local call: Call = {
		remote = remote:GetFullName(),
		direction = direction,
		from = from,
		at = os.clock(),
		args = Serialize.Render(args),
		captured = Handover.Keep(args),
	}
	if outcome then
		call.results = if outcome.results then Serialize.Render(outcome.results) else nil
		call.error = if outcome.error ~= nil then Failure.Text(outcome.error) else nil
		call.duration = outcome.duration
	end
	calls[seen % MAX_CALLS + 1] = call
	seen += 1
end

local function listen(remote: any, watch: Watch): RBXScriptConnection
	-- What was queued arrives with the connection, so within this frame.
	local starting = not remote:IsA("UnreliableRemoteEvent")
	task.delay(0, function()
		starting = false
	end)
	local function hear(direction: string, from: string?, args: Handover.Packed)
		if starting then watch.taken += 1 end
		Remotes.Record(remote, direction, from, args)
	end
	if RunService:IsServer() then
		return remote.OnServerEvent:Connect(function(player: Player, ...)
			hear("client to server", player.Name, table.pack(...))
		end)
	end
	return remote.OnClientEvent:Connect(function(...)
		hear("server to client", nil, table.pack(...))
	end)
end

local function forget(remote: Instance)
	local watch = watches[remote]
	if not watch then
		return
	end
	watches[remote] = nil
	watch.destroying:Disconnect()
	if watch.listener then
		watch.listener:Disconnect()
	end
end

local function forgetRoot(root: Instance)
	local connections: { RBXScriptConnection } = roots[root] or {}
	for _, connection in connections do
		connection:Disconnect()
	end
	roots[root] = nil
end

-- Returns nil once the remote is being watched, or why it can't be.
function Remotes.Watch(remote: Instance): string?
	local isFunction = remote:IsA("RemoteFunction")
	if not isFunction and not remote:IsA("RemoteEvent") and not remote:IsA("UnreliableRemoteEvent") then
		return `{remote:GetFullName()} is a {remote.ClassName}, not a remote`
	end
	if Handover.IsOurs(remote) then
		return `{remote:GetFullName()} is Gizmo's own`
	end
	if not watches[remote] then
		stoppedNotes = nil
		local watch: Watch = {
			path = remote:GetFullName(),
			taken = 0,
			destroying = remote.Destroying:Connect(function()
				forget(remote)
			end),
		}
		watches[remote] = watch
		if not isFunction then
			watch.listener = listen(remote, watch)
		end
	end
	return if isFunction and not intercepted[remote]
		then `{remote:GetFullName()} is a RemoteFunction, whose one callback is the game's, so its calls can't be watched`
		else nil
end

local function named(paths: { string }): string
	table.sort(paths)
	local shown = table.concat(paths, ", ", 1, math.min(#paths, MAX_NAMED))
	return if #paths > MAX_NAMED then `{shown} and {#paths - MAX_NAMED} more` else shown
end

-- What a reader of the calls would otherwise get wrong. `root` limits it to the remotes under it.
local function notes(root: Instance?): string?
	local functions: { string }, taken: { string } = {}, {}
	for remote, watch in watches do
		if root and not remote:IsDescendantOf(root) then
			continue
		end
		if watch.taken > 0 then
			table.insert(taken, `{watch.path} ({watch.taken})`)
		elseif not watch.listener and not intercepted[remote] then
			table.insert(functions, watch.path)
		end
	end
	local lines: { string } = {}
	if #functions > 0 then
		table.insert(lines, `not watched, since a RemoteFunction has one callback: {named(functions)}`)
	end
	if #taken > 0 then
		table.insert(lines, `came in as the watch started, so the game missed them if it hadn't connected yet: {named(taken)}`)
	end
	return if #lines > 0 then table.concat(lines, "\n") else nil
end

-- Every remote under `root`, plus any added later, so a remote created after the watch started
-- still gets seen. Returns how many it watches there and what to know about the rest.
function Remotes.WatchAll(root: Instance): (number, string?)
	if not roots[root] then
		roots[root] = {
			root.DescendantAdded:Connect(function(descendant: Instance)
				-- Lets the code that made it connect first.
				task.defer(function()
					if roots[root] and descendant:IsDescendantOf(root) then
						Remotes.Watch(descendant)
					end
				end)
			end),
			root.Destroying:Connect(function()
				forgetRoot(root)
			end),
		}
	end

	local found = 0
	for _, descendant in root:GetDescendants() do
		if not Remotes.Watch(descendant) then
			found += 1
		end
	end
	return found, notes(root)
end

-- The newest calls, oldest first.
function Remotes.Calls(): { Call }
	local ordered: { Call } = {}
	for index = math.max(seen - MAX_CALLS, 0), seen - 1 do
		table.insert(ordered, calls[index % MAX_CALLS + 1])
	end
	return ordered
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
local function kindOf(value: any): string
	return if typeof(value) == "Instance" then `{value.ClassName} {value:GetFullName()}` else typeof(value)
end

-- What the game's own traffic looks like: every remote seen, with a real set of arguments. JSON
-- safe on purpose -- write it to ctx from a server event and read it from a client event, and the
-- fuzzer stops guessing at shapes it could have just been told.
function Remotes.Shapes(): { Shape }
	local shapes: { Shape } = {}
	local byRemote: { [string]: Shape } = {}
	-- A later call is likelier to be the interesting one than the first, often an empty init ping.
	local latest: { [string]: Call } = {}

	for _, call in Remotes.Calls() do
		if not byRemote[call.remote] then
			local instance = Path.Resolve(call.remote)
			local started: Shape = {
				remote = call.remote,
				class = if instance then instance.ClassName else "unknown",
				direction = call.direction,
				calls = 0,
				signature = {},
				args = "",
				sample = nil,
			}
			byRemote[call.remote] = started
			table.insert(shapes, started)
		end
		byRemote[call.remote].calls += 1
		latest[call.remote] = call
	end

	for _, shape in shapes do
		local call = latest[shape.remote]
		shape.args = call.args
		for index = 1, call.captured.n do
			table.insert(shape.signature, kindOf(call.captured[index]))
		end
		-- Only the server hears what clients send, and only a client can send it again.
		shape.sample = if RunService:IsServer() then Handover.Offer(call.captured) else nil
	end
	return shapes
end

local function describe(call: Call): string
	local line = `  {call.remote}{if call.from then ` from {call.from}` else ""} {call.args}`
	if call.error then
		line ..= ` failed: {call.error}`
	elseif call.results then
		line ..= ` -> {call.results}`
	end
	return if call.duration then string.format("%s (%.1fms)", line, call.duration * 1000) else line
end

function Remotes.Report(): string
	local note = notes() or stoppedNotes
	local kept = Remotes.Calls()
	if #kept == 0 then
		return if note then `no remote traffic seen\n{note}` else "no remote traffic seen"
	end

	local counts: { [string]: number } = {}
	local order: { string } = {}
	for _, call in kept do
		local key = `{call.remote} ({call.direction})`
		if not counts[key] then
			table.insert(order, key)
		end
		counts[key] = (counts[key] or 0) + 1
	end

	local older = if seen > #kept then ` ({seen - #kept} older ones dropped)` else ""
	local lines = { `{#kept} call(s) across {#order} remote(s){older}:` }
	for _, key in order do
		table.insert(lines, `  {counts[key]}x {key}`)
	end
	table.insert(lines, "")
	table.insert(lines, "most recent:")
	for index = math.max(#kept - 9, 1), #kept do
		table.insert(lines, describe(kept[index]))
	end
	if note then
		table.insert(lines, note)
	end
	return table.concat(lines, "\n")
end

-- Stops listening. What was heard stays, so Report still works afterwards.
function Remotes.Stop()
	stoppedNotes = notes() or stoppedNotes
	for root in table.clone(roots) do
		forgetRoot(root)
	end
	for remote in table.clone(watches) do
		forget(remote)
	end
end

-- Forgets the calls, and goes on watching.
function Remotes.Clear()
	table.clear(calls)
	seen = 0
	stoppedNotes = nil
	for _, watch in watches do
		watch.taken = 0
	end
end

return Remotes
