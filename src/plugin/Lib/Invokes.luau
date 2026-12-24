--!strict

-- The RemoteFunction calls that Playtest/InvokeTap.luau records in this VM, and what it can't see.

local RunService = game:GetService("RunService")

local Host: any = require(script.Parent.Parent.Exec.Host)

export type Call = {
	remote: Instance,
	-- OnServerInvoke or OnClientInvoke.
	name: string,
	from: string?,
	-- Both are table.pack'd copies, taken before the handler ran and as it returned.
	args: { any },
	results: { any }?,
	started: number,
	duration: number?,
	-- An error can be nil, so `failed` says whether there was one.
	failed: boolean?,
	error: any,
	trace: string?,
}

type Outcome = { results: { any }?, error: any, duration: number?, trace: string? }
type Record = (remote: Instance, direction: string, from: string?, args: { any }, outcome: Outcome?) -> ()

local HUB = "__GIZMO_Invokes"
local RAN = "__GIZMO_Ran"
local MAX_NAMED = 5

local Invokes = {}

local function hub(): any
	local found: any = rawget(_G :: any, HUB)
	if not found then
		-- The rewritten scripts add their half to it when the first one runs.
		found = { waiting = {}, missed = 0, open = {}, handled = {} }
		rawset(_G :: any, HUB, found)
	end
	return found
end

local function pass(record: Record, call: Call)
	record(call.remote, if call.name == "OnServerInvoke" then "client to server" else "server to client", call.from, call.args, {
		results = call.results,
		error = if call.failed and call.error == nil then "nil" else call.error,
		duration = call.duration,
		trace = call.trace,
	})
end

-- Hands over every call so far, then each one as it finishes.
function Invokes.Connect(record: Record)
	local shared = hub()
	local waiting: { Call } = shared.waiting
	shared.waiting = {}
	shared.sink = function(call: Call)
		pass(record, call)
	end
	for _, call in waiting do
		pass(record, call)
	end
end

-- Whether calls to `remote` that this side answers are being recorded.
function Invokes.Covers(remote: Instance): boolean
	return hub().handled[remote] == true
end

local function some(items: { string }): string
	local shown = table.concat(items, "; ", 1, math.min(#items, MAX_NAMED))
	return if #items > MAX_NAMED then `{shown}; and {#items - MAX_NAMED} more` else shown
end

local function asked(): any
	-- Only the plugin of the server's DataModel knows, and only the game's side can ask it.
	if not Host.Ask or not RunService:IsServer() then return nil end
	local ok, report = pcall(Host.Ask, "Boot", "Report")
	return if ok then report else nil
end

-- One line per thing the calls don't show, or nil.
function Invokes.Notes(): string?
	local shared = hub()
	local lines: { string } = {}

	local unanswered: { string } = {}
	for call: any in shared.open do
		local who = if call.from then ` from {call.from}` else ""
		table.insert(unanswered, string.format("%s%s (%.1fs)", call.remote:GetFullName(), who, os.clock() - call.started))
	end
	if #unanswered > 0 then
		table.sort(unanswered)
		table.insert(lines, `RemoteFunction calls with no reply yet: {some(unanswered)}`)
	end
	if shared.missed > 0 then
		table.insert(lines, `{shared.missed} RemoteFunction call(s) not recorded: nothing had read the first {#shared.waiting}`)
	end

	local report = asked()
	if report then
		local ran: any = rawget(_G :: any, RAN) or {}
		local late: { string } = {}
		for _, changed in report.changed do
			-- A client-only script never runs here, and a patch without handlers may be one.
			if changed.onServer and not ran[changed.id] then table.insert(late, changed.path) end
		end
		if #late > 0 then
			table.insert(lines, `handlers not watched, because these ran before Gizmo could change them or haven't run yet: {some(late)}`)
		end
		if #report.notCovered > 0 then table.insert(lines, `RemoteFunction handlers not watched: {some(report.notCovered)}`) end
	end

	local counted, vms = pcall(function(): any
		return (game:GetService("SharedTableRegistry"):GetSharedTable(HUB) :: any).count
	end)
	local others = if counted and type(vms) == "number" then vms - (if shared.counted then 1 else 0) else 0
	if others > 0 then table.insert(lines, `{others} Actor VM(s) also set handlers, whose calls aren't recorded here`) end
	return if #lines > 0 then table.concat(lines, "\n") else nil
end

return Invokes
