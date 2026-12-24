--!strict

-- Starts a playtest that records RemoteFunction calls, from the edit window.
--
-- It works by logpoints set just before the start and removed once the test has them: they run from the
-- game's first line, long before a plugin loads there, and no script's text is ever touched.

local RunService = game:GetService("RunService")

local Deadline = require(script.Parent.Parent.Exec.Deadline)
local InvokePoints = require(script.Parent.InvokePoints)
local Query = require(script.Parent.Parent.Lib.Query)
local Scope = require(script.Parent.Parent.Exec.Scope)
local Session = require(script.Parent.Session)

type Placed = { instance: Instance, line: number }

local InvokeWatch = {}

local MAX_NAMED = 10
-- What these hold is copied before it runs, and a breakpoint stays with the original.
local COPIED: { string } = { "StarterGui", "StarterPack", "StarterPlayer" }

local placed: { Placed } = {}

local function some(items: { string }): string
	local shown = table.concat(items, "\n  ", 1, math.min(#items, MAX_NAMED))
	return if #items > MAX_NAMED then `{shown}\n  and {#items - MAX_NAMED} more` else shown
end

local function debugger(): any
	return game:GetService("ScriptDebuggerService" :: any)
end

-- Takes back every logpoint still set. Safe to call at any time.
function InvokeWatch.Remove()
	local mine = placed
	placed = {}
	for _, point in mine do
		pcall(function()
			debugger():RemoveBreakpoint(point.instance, point.line)
		end)
	end
end

local function whyUnreachable(instance: Instance): string?
	if instance:GetActor() then return "it runs in an Actor, where the debugger's behaviour is undefined" end
	for _, name in COPIED do
		if instance:IsDescendantOf(game:GetService(name :: any)) then return `{name} runs copies of its scripts, which a breakpoint doesn't reach` end
	end
	if instance:IsA("BaseScript") and instance:IsDescendantOf(game:GetService("ServerStorage")) then
		return "only copies of it can run, which a breakpoint doesn't reach"
	end
	return nil
end

-- Returns why not when the debugger didn't put it exactly there.
local function place(instance: Instance, point: InvokePoints.Point): string?
	local ok, result = pcall(function(): any
		return debugger():AddBreakpoint(instance, { Line = point.line, LogMessage = point.message, ContinueExecution = true })
	end)
	if not ok then return tostring(result) end
	local line = result.Line or point.line
	table.insert(placed, { instance = instance, line = line })
	if result.Verified == false then return result.Message or "Studio refused it" end
	return if line ~= point.line then `Studio moved it to line {line}` else nil
end

type Set = { onServer: number, onClient: number, notWatched: { string }, lines: number }

local function setAll(): Set
	local set: Set = { onServer = 0, onClient = 0, notWatched = {}, lines = 0 }
	for _, instance in Query.Find(nil, "LuaSourceContainer") do
		local path = instance:GetFullName()
		local readable, source = pcall(function(): any
			return (instance :: any).Source
		end)
		if not readable then
			table.insert(set.notWatched, `{path}: its source can't be read`)
			continue
		end
		local asset = string.match(source, "require%s*%(?%s*(%d%d%d+)")
		if asset then table.insert(set.notWatched, `{path}: any handler in the module it loads from asset {asset}`) end
		if not InvokePoints.Mentions(source) then continue end

		local plan = InvokePoints.Plan(source, path)
		local unreachable = if #plan.points > 0 then whyUnreachable(instance) else nil
		if unreachable then
			table.insert(set.notWatched, `{path}: {unreachable}`)
			continue
		end
		table.move(plan.notWatched, 1, #plan.notWatched, #set.notWatched + 1, set.notWatched)

		-- All or nothing for a script: a handler seen to start but not to return would mislead.
		local before, problem = #placed, nil :: string?
		for _, point in plan.points do
			problem = place(instance, point)
			if problem then
				table.insert(set.notWatched, `{path}:{point.line}: the logpoint couldn't be set, so nothing in this script is watched: {problem}`)
				break
			end
		end
		if problem then
			for index = #placed, before + 1, -1 do
				local point = table.remove(placed, index) :: Placed
				pcall(function()
					debugger():RemoveBreakpoint(point.instance, point.line)
				end)
			end
			continue
		end
		set.onServer += plan.onServer
		set.onClient += plan.onClient
		set.lines += #plan.points
	end
	return set
end

local function start(players: number): string
	local failure = Session.Stop()
	if failure then error(failure, 0) end
	InvokeWatch.Remove()

	local set = setAll()
	local missed = if #set.notWatched > 0 then `\nNot watched:\n  {some(set.notWatched)}` else ""
	if set.lines == 0 then error(`no RemoteFunction handler here can be watched, so no playtest was started{missed}`, 0) end

	failure = Session.Start(players)
	-- A client gets its breakpoints when it starts, which is after the server is up.
	if not failure then failure = Session.Await(if set.onClient > 0 then players else 0) end
	InvokeWatch.Remove()
	if not failure then failure = Session.Await(players) end
	Session.EndIfCancelled()
	if failure then error(failure, 0) end
	return `Playtest running, with {set.onServer} OnServerInvoke and {set.onClient} OnClientInvoke handler(s) watched. `
		.. "gizmo.Remotes.Report() on the server or a client lists the calls. Of an inline handler only the parameters "
		.. "it declares are visible, and its result only where a return is plain names and constants. Copies made while "
		.. `the game runs aren't watched. This used {set.lines} logpoint(s): a breakpoint of yours on the same line is gone, `
		.. `since Studio keeps one per line and can't list them.{missed}`
end

function InvokeWatch.Playtest(players: number?): string
	if not RunService:IsEdit() then error("this starts a playtest, so call it from edit", 0) end
	local ok, answer, done = false, nil :: any, false
	-- Its own thread, so a caller that gives up or is cancelled can't leave the logpoints behind.
	local scope = Scope.Current()
	task.spawn(function()
		local own = Scope.Root(Deadline.In(nil), 0)
		Scope.Adopt(own)
		Scope.Cleanup(InvokeWatch.Remove)
		-- Shares its deadline, so a cancel still ends the wait.
		if scope then Scope.Adopt(scope) end
		ok, answer = pcall(start, math.clamp(players or 1, 1, 8))
		Scope.Clean(own)
		done = true
	end)
	while not done do
		task.wait()
	end
	if not ok then error(answer, 0) end
	return answer
end

return InvokeWatch
