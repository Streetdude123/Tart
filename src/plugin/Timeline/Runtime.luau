--!strict

-- The two halves of running a timeline inside one DataModel: the shared context, and the clock.
--
-- plain reads use the latest broadcast. Await synchronizes with a write from another peer

local UserInputService = game:GetService("UserInputService")

local Bridge = require(script.Parent.Parent.Bridge)
local Deadline = require(script.Parent.Parent.Exec.Deadline)
local Drawn = require(script.Parent.Parent.Exec.Drawn)
local Scope = require(script.Parent.Parent.Exec.Scope)
local Aim = require(script.Parent.Aim)

local Runtime = {}

export type Event = {
	at: number,
	blocking: boolean?,
	label: string?,
	run: (ctx: any, input: any, tart: any) -> ...any,
}

local DEFAULT_AWAIT = 5

-- `methods` as fields of `owner`, which a dot and a colon both call, since nothing tells a caller which it takes.
local function eitherWay(owner: any, methods: { [string]: (...any) -> ...any }, into: { [string]: any })
	for name, method in methods do
		into[name] = function(first: any, ...: any): ...any
			if first == owner then return method(...) end
			return method(first, ...)
		end
	end
end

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
	eitherWay(ctx, methods, callable)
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
function Runtime.Run(events: { Event }, ctx: any, input: any, tart: any, ending: Ending, note: (string) -> ()): boolean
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
		local ok, err = pcall(event.run, ctx, input, tart)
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

local BUTTONS: { [string]: Enum.UserInputType } = {
	left = Enum.UserInputType.MouseButton1,
	right = Enum.UserInputType.MouseButton2,
	middle = Enum.UserInputType.MouseButton3,
}

local TAP_SECONDS = 0.05
local SWIPE_SECONDS = 0.2
-- A window in the background draws about every fourth frame, so a game at 5 fps can take most of a second to.
local SEEN_SECONDS = 2
-- Once the display is off, each call only looks whether it's back.
local ASLEEP_SECONDS = 0.1

-- Every one of these throws on contact with the topbar, a core-bound key like Escape, a button
-- that's already down, or a mouse delta without a locked cursor. A failed keypress should cost
-- one line in the log, not the whole run, so each call is wrapped and the reason kept.
function Runtime.Input(): any
	local virtual = (UserInputService :: any):CreateVirtualInput()
	local held: { [string]: Enum.KeyCode? } = {}
	-- Where each button was last, since letting go of it over the top bar throws.
	local down: { [string]: Vector2? } = {}
	local fingers: { [number]: Vector2? } = {}
	local input: any = { problems = {} :: { string } }
	local methods = {}
	local frozen, toldFrozen = false, false

	local function attempt(what: string, action: () -> ...any): boolean
		local ok, err = pcall(action)
		if not ok then
			table.insert(input.problems, `{what}: {err}`)
		end
		return ok
	end

	-- A game is handed its input once per drawn frame. So each call ends with this, and a hold is timed from it.
	local function seen(isPointer: boolean)
		local drawn = Drawn.Frames(1, if frozen then ASLEEP_SECONDS else SEEN_SECONDS)
		-- The run's own time ran out, which says nothing about the display.
		if not drawn and Deadline.Passed(Scope.Deadline()) then return end
		frozen = not drawn
		if frozen and isPointer and not toldFrozen then
			toldFrozen = true
			table.insert(input.problems, Drawn.FROZEN)
		end
	end

	local function keyCode(name: string): Enum.KeyCode?
		local code = (Enum.KeyCode :: any)[name]
		if not code then
			table.insert(input.problems, `no KeyCode named "{name}"`)
		end
		return code
	end

	function methods.Hold(name: string)
		local code = keyCode(name)
		if not code or held[name] then
			return
		end
		local pressed = attempt(`Hold "{name}"`, function()
			virtual:SendKey(true, code)
		end)
		if pressed then
			held[name] = code
			seen(false)
		end
	end

	local function keyUp(name: string): boolean
		local code = held[name]
		held[name] = nil
		return code ~= nil and attempt(`Release "{name}"`, function()
			virtual:SendKey(false, code)
		end)
	end

	function methods.Release(name: string)
		if keyUp(name) then seen(false) end
	end

	function methods.Tap(name: string, hold: number?)
		methods.Hold(name)
		if not held[name] then return end
		task.wait(hold or TAP_SECONDS)
		methods.Release(name)
	end

	-- A place in a call is x, y from the corner of the full screen, or a GuiObject. Returns what comes after it too.
	local function place(what: string, isPress: boolean, values: { any }, at: number): (Vector2?, number)
		local value: any = values[at]
		if typeof(value) == "Instance" then
			local point, why = Aim.Reach(value, isPress, what ~= "Touch")
			if not point then table.insert(input.problems, `{what}: {why}`) end
			return point, at + 1
		end
		local x, y = tonumber(value), tonumber(values[at + 1])
		if x and y then return Vector2.new(x, y), at + 2 end
		table.insert(input.problems, `{what} wants x, y or a GuiObject, not {typeof(value)}`)
		return nil, at
	end

	local function move(to: Vector2): boolean
		return attempt(`Move to {to.X},{to.Y}`, function()
			virtual:SendMousePosition(to)
		end)
	end

	function methods.Move(...: any)
		local to = place("Move", false, { ... }, 1)
		if to and move(to) then seen(true) end
	end

	local function press(what: string, name: string, at: Vector2): boolean
		move(at)
		local pressed = attempt(what, function()
			virtual:SendMouseButton(at, BUTTONS[name], true)
		end)
		if pressed then
			down[name] = at
			seen(true)
		end
		return pressed
	end

	local function buttonUp(name: string): boolean
		local at = down[name]
		down[name] = nil
		return at ~= nil and attempt(`Release {name} button`, function()
			virtual:SendMouseButton(at, BUTTONS[name], false)
		end)
	end

	function methods.Click(...: any)
		local values = { ... }
		local at, after = place("Click", true, values, 1)
		if not at then return end
		local name = values[after] or "left"
		if not BUTTONS[name] then
			table.insert(input.problems, `no mouse button named "{name}"`)
			return
		end

		if not press(`Click {name} at {at.X},{at.Y}`, name, at) then return end
		task.wait(TAP_SECONDS)
		if buttonUp(name) then seen(true) end
	end

	function methods.Drag(...: any)
		local values = { ... }
		local from, second = place("Drag", true, values, 1)
		if not from then return end
		local to, after = place("Drag", false, values, second)
		if not to then return end
		local count = math.ceil(math.max(values[after] or 10, 1))

		if not press("Drag press", "left", from) then return end
		-- The steps keep the same pace in every window: only where they start and end has to be seen.
		for step = 1, count do
			if step > 1 then task.wait() end
			-- Teardown lets go of a button whose event is still going.
			if not down.left then return end
			local point = from:Lerp(to, step / count)
			if move(point) then down.left = point end
		end
		seen(true)
		if buttonUp("left") then seen(true) end
	end

	local function fingerUp(id: number, called: number): boolean
		local at = fingers[id]
		fingers[id] = nil
		return at ~= nil and attempt(`Lift finger {called}`, function()
			virtual:SendTouch(id, Enum.UserInputState.End, at)
		end)
	end

	-- A finger is the places it goes through, {x, y, x, y, ...}; pass a list of them for several. They touch
	-- down together, move for `seconds` and lift together, so one point is a tap or a hold and two a drag.
	function methods.Touch(gesture: any, seconds: number?)
		local paths: { { Vector2 } } = {}
		local longest = 0
		if typeof(gesture) ~= "table" then gesture = { gesture } end
		for _, places in if typeof(gesture[1]) == "table" then gesture else { gesture } do
			local path: { Vector2 } = {}
			local index = 1
			repeat
				local point: Vector2?
				point, index = place("Touch", #places == 1, places, index)
				if not point then return end
				table.insert(path, point)
			until index > #places
			longest = math.max(longest, #path)
			table.insert(paths, path)
		end

		local ids: { number } = {}
		local function lift()
			local lifted = false
			for finger, id in ids do
				lifted = fingerUp(id, finger) or lifted
			end
			if lifted then seen(true) end
		end
		for finger, path in paths do
			local id = 1
			while fingers[id] do
				id += 1
			end
			local touched = attempt(`Touch at {path[1].X},{path[1].Y}`, function()
				virtual:SendTouch(id, Enum.UserInputState.Begin, path[1])
			end)
			if not touched then
				lift()
				return
			end
			ids[finger], fingers[id] = id, path[1]
		end

		seen(true)

		local length = seconds or (if longest > 1 then SWIPE_SECONDS else TAP_SECONDS)
		local started = os.clock()
		local progress = 0
		while progress < 1 do
			task.wait()
			progress = if length > 0 then math.min((os.clock() - started) / length, 1) else 1
			for finger, path in paths do
				-- Teardown lifts a finger whose event is still going.
				if #path == 1 or not fingers[ids[finger]] then continue end
				local along = progress * (#path - 1)
				local leg = math.min(math.floor(along) + 1, #path - 1)
				local at = path[leg]:Lerp(path[leg + 1], along - leg + 1)
				local moved = attempt("Touch move", function()
					virtual:SendTouch(ids[finger], Enum.UserInputState.Change, at)
				end)
				if not moved then
					lift()
					return
				end
				fingers[ids[finger]] = at
			end
		end
		lift()
	end

	function methods.Type(text: string)
		local typed = attempt(`Type {#text} chars`, function()
			virtual:SendTextInput(text)
		end)
		if typed then seen(false) end
	end

	function methods.Scroll(...: any)
		local values = { ... }
		local at, after = place("Scroll", false, values, 1)
		if not at then return end
		local amount = values[after]
		local scrolled = attempt(`Scroll {amount}`, function()
			virtual:SendPointerAction(at, { Wheel = amount })
		end)
		if scrolled then seen(true) end
	end

	-- Runs at teardown however the run ended, because a Hold whose Release never came -- an event
	-- that errored between the two, say -- leaves that key down for everything after it. It never waits: the run is over.
	function methods.ReleaseEverything()
		for name in held do
			keyUp(name)
		end
		for name in down do
			buttonUp(name)
		end
		for id in fingers do
			fingerUp(id, id)
		end
	end

	eitherWay(input, methods, input)
	return input
end

return Runtime
