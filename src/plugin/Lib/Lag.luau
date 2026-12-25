--!strict

-- Measures one side of a playtest for Lib/Verdict.luau, which says what is wrong with it.

local Players = game:GetService("Players")
local RunService = game:GetService("RunService")
local Stats: any = game:GetService("Stats")

local Blame = require(script.Parent.Blame)
local Drawing = require(script.Parent.Drawing)
local Failure = require(script.Parent.Parent.Exec.Failure)
local Memory = require(script.Parent.Memory)
local Sampler = require(script.Parent.Sampler)
local Samples = require(script.Parent.Samples)
local Scope = require(script.Parent.Parent.Exec.Scope)
local Traffic = require(script.Parent.Traffic)
local Verdict = require(script.Parent.Verdict)

-- Under this it is settling, not moving.
local MOVING_SPEED = 0.1
local SETTLE_SECONDS = 0.2
local FIRES: { [string]: boolean } = { FireServer = true, InvokeServer = true }

local Lag = {}

-- An engine call is the doing of the script function that makes it.
local function scriptsOf(samples: Samples.Samples, frames: number, spentBy: (Samples.Function) -> number): { Verdict.Culprit }
	local spent: { [string]: number } = {}
	local calls: { [string]: { name: string, ms: number } } = {}
	for _, row in samples.functions do
		local where = if row.script or not row.caller then Samples.Where(row) else row.caller
		local ms = spentBy(row)
		spent[where] = (spent[where] or 0) + ms
		if not row.script and ms > (if calls[where] then calls[where].ms else 0) then
			calls[where] = { name = row.name, ms = ms }
		end
	end
	local all: { Verdict.Culprit } = {}
	for where, ms in spent do
		local call = calls[where]
		local mostly = if call and call.ms > ms / 2 and call.name ~= where then `, mostly {call.name}` else ""
		table.insert(all, { name = where, amount = string.format("%.1f ms%s", ms / frames, mostly), weight = ms })
	end
	return Verdict.Worst(all)
end

local function interfacesNow(): { Verdict.Culprit }
	local shown: { [Instance]: number } = {}
	local function show(parent: Instance)
		for _, element: any in parent:GetChildren() do
			if element:IsA("GuiObject") then
				if not element.Visible then continue end
				shown[element] = 1
			elseif element:IsA("LayerCollector") and not (element:IsA("ScreenGui") and element.Enabled) then
				continue
			end
			show(element)
		end
	end
	show((Players.LocalPlayer :: any).PlayerGui)
	local culprits: { Verdict.Culprit } = {}
	for _, place in Blame.Places(shown) do
		table.insert(culprits, { name = place.name, amount = "", weight = place.share })
	end
	return culprits
end

local function moversNow(): { Verdict.Culprit }
	local moving: { [Instance]: number } = {}
	for _, part: any in workspace:QueryDescendants("BasePart") do
		if part.Anchored or part.AssemblyLinearVelocity.Magnitude + part.AssemblyAngularVelocity.Magnitude < MOVING_SPEED then continue end
		moving[part] = 1
	end
	local culprits: { Verdict.Culprit } = {}
	for _, place in Blame.Places(moving) do
		table.insert(culprits, { name = place.name, amount = "moving", weight = place.share })
	end
	return Verdict.Worst(culprits)
end

-- A game that is slow in every frame is slow, not freezing.
local function freezesOf(gaps: { number }): { count: number, worstMs: number, totalMs: number }
	local freezes = { count = 0, worstMs = 0, totalMs = 0 }
	if #gaps == 0 then return freezes end
	local sorted = table.clone(gaps)
	table.sort(sorted)
	local least = math.max(Verdict.FREEZE_MS, 2 * sorted[math.ceil(#sorted / 2)])
	for _, gap in gaps do
		if gap < least then continue end
		freezes.count += 1
		freezes.totalMs += gap
		freezes.worstMs = math.max(freezes.worstMs, gap)
	end
	return freezes
end

function Lag.Measure(seconds: number): Verdict.Side
	local readings: { Memory.Reading } = {}
	local notes: { string } = {}
	local unread: string? = nil
	local function readMemory()
		local ok, reading: any = pcall(Memory.Read)
		if ok then table.insert(readings, reading) else unread = `memory not read: {Failure.Text(reading)}` end
	end

	local frames, draws, lastAt = 0, 0, nil :: number?
	local gaps: { number } = {}
	local sums = { physics = 0, received = 0, physicsSent = 0, triangles = 0, drawCalls = 0, interfaceCalls = 0 }
	local function watchFrame()
		local now = os.clock()
		if lastAt then table.insert(gaps, (now - lastAt) * 1000) end
		lastAt = now
		frames += 1
		sums.physics += Stats.PhysicsStepTimeMs
		sums.received += Stats.DataReceiveKbps + Stats.PhysicsReceiveKbps
		sums.physicsSent += Stats.PhysicsSendKbps
		local triangles, drawCalls = Drawing.Count()
		sums.triangles += triangles
		sums.drawCalls += drawCalls
		sums.interfaceCalls += Stats.UI2DDrawcallCount
	end
	-- Reading the memory can hold up a frame of either side, which isn't the game's doing.
	local pausedUntil = math.huge

	readMemory()
	local hear = Traffic.Watch()
	local unsampled = Sampler.Start()
	local startedAt = os.clock()
	local connection = RunService.Heartbeat:Connect(function()
		if os.clock() >= pausedUntil then watchFrame() else lastAt = nil end
	end)
	pausedUntil = startedAt + SETTLE_SECONDS
	local drawing = if RunService:IsClient() then RunService.PreRender:Connect(function()
		if os.clock() >= pausedUntil then draws += 1 end
	end) else nil
	local unwatch = Scope.Owe(function()
		connection:Disconnect()
		if drawing then drawing:Disconnect() end
		Sampler.Stop()
	end)
	Scope.Wait(seconds / 2)
	pausedUntil = math.huge
	readMemory()
	pausedUntil = os.clock() + SETTLE_SECONDS
	Scope.Wait(seconds / 2)
	unwatch()
	local took = os.clock() - startedAt
	local traffic = hear()
	if traffic.note then table.insert(notes, traffic.note) end
	readMemory()
	local samples = if unsampled then Samples.Failed(unsampled) else Sampler.Read()
	if unread then table.insert(notes, unread) end
	if samples.problem then table.insert(notes, `scripts not sampled: {samples.problem}`) end

	local watchedMs = 0
	for _, gap in gaps do
		watchedMs += gap
	end
	-- Sampling went on while the frames weren't watched.
	local sampledFrames = if watchedMs > 0 and samples.windowMs > 0 then frames * samples.windowMs / watchedMs else math.max(frames, 1)

	-- Studio draws a window without focus 15 times a second, so what scripts do for each picture costs a player more.
	local undrawn = if draws > 0 then math.max(frames / draws, 1) else 1
	local function spentBy(row: Samples.Function): number
		return row.ownMs + row.drawnMs * (undrawn - 1)
	end
	local luauMs, firingMs, firingSpent = 0, 0, 0
	for _, row in samples.functions do
		luauMs += spentBy(row)
		if row.script or not FIRES[string.match(row.name, "[%w]+$") or ""] then continue end
		firingMs += row.ownMs
		firingSpent += spentBy(row)
	end

	frames = math.max(frames, 1)
	local side: Verdict.Side = {
		seconds = math.round(took),
		frames = frames,
		scriptMs = luauMs / sampledFrames,
		physicsMs = sums.physics / frames,
		freezes = freezesOf(gaps),
		scripts = scriptsOf(samples, sampledFrames, spentBy),
		movers = {},
		received = sums.received / frames,
		draws = if watchedMs > 0 then draws * 1000 / watchedMs else 0,
		undrawn = undrawn,
		sendsUndrawn = if firingMs > 0 then firingSpent / firingMs else nil,
		physicsSent = sums.physicsSent / frames,
		heard = traffic.heard,
		heardKb = traffic.heardKb,
		heardPace = traffic.heardPace,
		changes = traffic.changes,
		jerky = traffic.jerky,
		triangles = sums.triangles / frames,
		drawCalls = sums.drawCalls / frames,
		drawers = {},
		interfaceCalls = sums.interfaceCalls / frames,
		interfaces = {},
		growing = if #readings == 3 then Memory.Steady(readings) else {},
		notes = notes,
	}
	if side.physicsMs >= Verdict.PHYSICS_MS then side.movers = moversNow() end
	if draws > 0 and Verdict.Drawn(side.triangles, side.drawCalls) >= 1 then side.drawers = Drawing.Places(Verdict.Drawn) end
	if draws > 0 and side.interfaceCalls >= Verdict.INTERFACE_CALLS then side.interfaces = interfacesNow() end
	return side
end

return Lag
