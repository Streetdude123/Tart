--!strict

-- What the breakpoints that Lib/Marker.luau places report to, in the game's VM. A breakpoint's condition calls
-- one global with the marks on its line, which this counts or times; it answers false, so nothing stops.

local RunService = game:GetService("RunService")

export type Tally = {
	-- Times a function was entered, or a section ran from its start to its end.
	count: number,
	-- Sections only, in ms.
	total: number,
	max: number,
	worstFrame: number,
	-- Sections that started and either yielded, returned early or errored, so they have no time.
	unfinished: number,
}

type Mark = { tally: Tally, startedAt: number?, startedIn: number, inFrame: number, frame: number }

local HOOK = "__GIZMO_Mark"
-- Playtest/InvokeHook.luau's.
local WATCH = "__GIZMO_Invokes"
local COUNT, START, STOP = 0, 1, 2
local KINDS = 3

local Marks = {
	-- Tolerates the hook being gone, since a breakpoint can outlive the call that placed it.
	Condition = `_G.{HOOK} ~= nil and _G.{HOOK}(%s)`,
}

local marks: { Mark } = {}
local frame = 0
local beat: RBXScriptConnection? = nil

function Marks.Count(id: number): number
	return id * KINDS + COUNT
end

function Marks.Start(id: number): number
	return id * KINDS + START
end

function Marks.Stop(id: number): number
	return id * KINDS + STOP
end

local function fresh(): Mark
	return {
		tally = { count = 0, total = 0, max = 0, worstFrame = 0, unfinished = 0 },
		startedIn = 0,
		inFrame = 0,
		frame = 0,
	}
end

local function hit(...: number): boolean
	-- Read first here and last below, so a section's time leaves this function out.
	local now = os.clock()
	local starts = false
	for _, op in { ... } do
		local mark, kind = marks[op // KINDS], op % KINDS
		if not mark then continue end
		local tally = mark.tally
		if kind == COUNT then
			tally.count += 1
		elseif kind == START then
			if mark.startedAt then tally.unfinished += 1 end
			mark.startedIn = frame
			starts = true
		elseif mark.startedAt then
			if mark.startedIn ~= frame then
				tally.unfinished += 1
			else
				local ms = (now - mark.startedAt) * 1000
				if mark.frame ~= frame then mark.frame, mark.inFrame = frame, 0 end
				mark.inFrame += ms
				tally.count += 1
				tally.total += ms
				tally.max = math.max(tally.max, ms)
				tally.worstFrame = math.max(tally.worstFrame, mark.inFrame)
			end
			mark.startedAt = nil
		end
	end
	if starts then
		for _, op in { ... } do
			local mark = marks[op // KINDS]
			if mark and op % KINDS == START then mark.startedAt = os.clock() end
		end
	end
	return false
end

-- Returns whether logpoints are recording RemoteFunction calls in this VM too.
function Marks.Open(count: number): boolean
	marks = table.create(count)
	for id = 1, count do
		marks[id] = fresh()
	end
	beat = beat or RunService.Heartbeat:Connect(function()
		frame += 1
	end)
	rawset(_G :: any, HOOK, hit)
	return rawget(_G :: any, WATCH) ~= nil
end

-- Every tally so far, and back to zero.
function Marks.Take(): { Tally }
	local taken: { Tally } = {}
	for id, mark in marks do
		if mark.startedAt then mark.tally.unfinished += 1 end
		taken[id] = mark.tally
		marks[id] = fresh()
	end
	return taken
end

function Marks.Close()
	rawset(_G :: any, HOOK, nil)
	if beat then beat:Disconnect() end
	beat = nil
	marks = {}
end

return Marks
