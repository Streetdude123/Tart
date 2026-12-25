--!strict

-- The two halves of running a timeline inside one DataModel: the shared context, and the clock.
--
-- plain reads use the latest broadcast. Await synchronizes with a write from another peer

local Bridge = require(script.Parent.Parent.Bridge)
local EitherWay = require(script.Parent.Parent.Exec.EitherWay)
local Scope = require(script.Parent.Parent.Exec.Scope)

local Runtime = {}

export type Event = {
	at: number,
	blocking: boolean?,
	label: string?,
	run: (ctx: any, tart: any) -> (),
}

local DEFAULT_AWAIT = 5

-- `where` names this context in the write log: "plugin", "server", "client 2".
function Runtime.Context(where: string, snapshot: { [string]: any }?): any
	local methods = {}

	-- Blocks until another context sets `key`. This is what turns a racy read into something the
	-- payload declares rather than a coin flip, and a miss is recorded -- so an assertion that fails
	-- because the value never arrived says so, instead of quietly reading nil.
	function methods.Await(key: string, timeout: number?): any
		local limit = timeout or DEFAULT_AWAIT
		local value = Bridge.CtxAwait(key, limit)
		if value ~= nil then
			return value
		end
		Bridge.CtxNote(`[{where}] Await("{key}") gave up after {limit}s`)
		return nil
	end

	function methods.Note(text: string)
		Bridge.CtxNote(`[{where}] {text}`)
	end

	function methods.Snapshot(): { [string]: any }
		local held = Bridge.CtxSnapshot()
		return if held then held.values else {}
	end

	local callable: { [string]: any } = {}
	local ctx: any = setmetatable({}, {
		__index = function(_: any, key: string): any
			if callable[key] then return callable[key] end
			if snapshot then return snapshot[key] end
			return Bridge.CtxRead(key)
		end,
		__newindex = function(_: any, key: string, value: any)
			Bridge.CtxSet(key, value, where)
			if snapshot then snapshot[key] = value end
		end,
	})
	EitherWay(ctx, methods, callable)
	return ctx
end

-- How late an event may fire before it's worth mentioning. A frame of slop is normal; a tenth of
-- a second means something before it ran long.
local OVERRUN = 0.1

-- What an event set off gets this long to show.
local TRAILING_SECONDS = 1

export type Ending = {
	-- From the start. Without `parts` the run lasts exactly this long, with them at most.
	duration: number,
	-- How many contexts this timeline has, when it ends once every event in all of them has returned.
	parts: number?,
	origin: string,
}

-- Fires each event when its time comes, then holds until its ending so trailing effects land. A
-- yielding event never delays the next one unless it asked to with `blocking`, which is what a
-- setup step wants. Running late is recorded rather than silently shifting everything after it.
function Runtime.Run(events: { Event }, ctx: any, tart: any, ending: Ending, note: (string) -> ()): boolean
	local succeeded: boolean = true
	-- table.sort may swap equals, and events of one time go in the order given.
	local place: { [Event]: number } = {}
	for index, event in events do
		place[event] = index
	end
	table.sort(events, function(a, b)
		return if a.at ~= b.at then a.at < b.at else place[a] < place[b]
	end)

	local started = os.clock()
	local unfinished = 0
	local function fire(event: Event)
		unfinished += 1
		local ok, err = pcall(event.run, ctx, tart)
		unfinished -= 1
		if not ok then
			succeeded = false
			local label = if event.label then ` ({event.label})` else ""
			note(`event at {event.at}s{label} failed: {err}`)
		end
	end

	for _, event in events do
		local elapsed = os.clock() - started
		if event.at > elapsed then
			task.wait(event.at - elapsed)
		elseif elapsed - event.at > OVERRUN then
			note(`event at {event.at}s fired {string.format("%.2f", elapsed - event.at)}s late`)
		end

		if event.blocking then
			fire(event)
		else
			Scope.Task.spawn(fire, event)
		end
	end

	local function left(): number
		return ending.duration - (os.clock() - started)
	end
	if ending.parts then
		while unfinished > 0 and left() > 0 do
			task.wait()
		end
		local isAlone = ending.parts == 1
		if unfinished == 0 and (isAlone or Bridge.CtxMeet(ending.origin, ending.parts, math.max(left(), 0))) then
			task.wait(TRAILING_SECONDS)
		end
	elseif left() > 0 then
		task.wait(left())
	end
	if unfinished > 0 then
		local advice = if ending.parts
			then `after {math.floor(ending.duration)}s, the most a timeline without duration waits; pass duration to choose`
			else "at the end, so what they do next isn't here; raise duration, or leave it out to wait for them"
		note(`{unfinished} event(s) still running {advice}`)
	end
	return succeeded
end

return Runtime
