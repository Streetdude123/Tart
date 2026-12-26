--!strict

-- What code sees as `tart.input` and as plain `input`: a player's keys, mouse and fingers, on the game's real input path.
-- A client has one of each, so code that runs at the same time shares them. A key is up once the last one that holds it
-- lets go, gestures of the mouse take turns, and every touch gets a finger of its own.

local RunService = game:GetService("RunService")
local UserInputService = game:GetService("UserInputService")

local Aim = require(script.Parent.Aim)
local Deadline = require(script.Parent.Parent.Exec.Deadline)
local Drawn = require(script.Parent.Parent.Exec.Drawn)
local EitherWay = require(script.Parent.Parent.Exec.EitherWay)
local Scope = require(script.Parent.Parent.Exec.Scope)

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
-- The default camera locks the mouse two frames after the right button goes down.
local LOCK_FRAMES = 5

type Key = { code: Enum.KeyCode, holders: { [Scope.Scope]: boolean } }
-- `at` is where it was last, since letting go of a button over the top bar throws.
type Press = { by: Scope.Scope, at: Vector2 }

local keys: { [string]: Key } = {}
local buttons: { [string]: Press } = {}
local fingers: { [number]: Press } = {}
-- Whose gesture has the mouse.
local turn: { by: Scope.Scope }? = nil
local users: { [Scope.Scope]: boolean } = setmetatable({}, { __mode = "k" }) :: any
local frozen = false
local virtual: any = nil

local function fail(what: string, why: any): never
	error(`input.{what}: {why}`, 0)
end

-- It throws on contact with the top bar, a core-bound key like Escape, or a button that's already down.
local function send(what: string, method: string, ...: any)
	local ok, err = pcall(virtual[method], virtual, ...)
	if not ok then fail(what, err) end
end

local function keyUp(name: string, by: Scope.Scope): boolean
	local key = keys[name]
	if not key or not key.holders[by] then return false end
	key.holders[by] = nil
	if next(key.holders) then return false end
	keys[name] = nil
	send("Release", "SendKey", false, key.code)
	return true
end

local function buttonUp(name: string, press: Press): boolean
	if buttons[name] ~= press then return false end
	buttons[name] = nil
	send("Release", "SendMouseButton", press.at, BUTTONS[name], false)
	return true
end

local function fingerUp(id: number, press: Press): boolean
	if fingers[id] ~= press then return false end
	fingers[id] = nil
	send("Touch", "SendTouch", id, Enum.UserInputState.End, press.at)
	return true
end

-- A game is handed its input once per drawn frame. So each call ends with this, and a hold is timed from it.
local function seen()
	local drawn = Drawn.Frames(1, if frozen then ASLEEP_SECONDS else SEEN_SECONDS)
	-- The run's own time ran out, which says nothing about the display.
	if not drawn and Deadline.Passed(Scope.Deadline()) then return end
	frozen = not drawn
end

-- Runs as the code ends however it ended, since a key it left down would stay so for everything after it. All of it at once, and
-- seen by the game before the call answers, so the next one doesn't find it still down.
local function letGo(by: Scope.Scope)
	local isSent = false
	local function try(up: (...any) -> boolean, ...: any)
		local ok, sent = pcall(up, ...)
		if not ok then warn(`[Tart] {sent}`) end
		isSent = isSent or ok and sent
	end
	for name in table.clone(keys) do
		try(keyUp, name, by)
	end
	for name, press in table.clone(buttons) do
		if press.by == by then try(buttonUp, name, press) end
	end
	for id, press in table.clone(fingers) do
		if press.by == by then try(fingerUp, id, press) end
	end
	if turn and turn.by == by then turn = nil end
	if isSent then seen() end
end

-- The code that this is called from.
local function user(what: string): Scope.Scope
	if not RunService:IsRunning() or not RunService:IsClient() then
		fail(what, "only a playtest's client has a player's keys and mouse; call it on a client")
	end
	local code = Scope.Code()
	if not code then fail(what, "it's for code that a call runs, and none is running any") end
	assert(code)
	if code.ended then fail(what, "the call this code is from has ended, and what it held was let go") end
	if not users[code] then
		users[code] = true
		Scope.Within(code, function()
			Scope.Cleanup(function()
				letGo(code)
			end)
		end)
	end
	virtual = virtual or (UserInputService :: any):CreateVirtualInput()
	return code
end

-- Keys get through with the display off, but nothing that points does.
local function pointed(what: string)
	seen()
	if frozen then fail(what, Drawn.FROZEN) end
end

local function withMouse(what: string, gesture: (by: Scope.Scope) -> ())
	local by = user(what)
	while turn do
		task.wait()
	end
	local mine = { by = by }
	turn = mine
	local ok, problem = pcall(gesture, by)
	if turn == mine then turn = nil end
	if not ok then error(problem, 0) end
end

-- A place in a call is x, y from the corner of the full screen, or a GuiObject. Returns what comes after it too.
local function place(what: string, isPress: boolean, values: { any }, at: number): (Vector2, number)
	local value: any = values[at]
	if typeof(value) == "Instance" then
		local point, why = Aim.Reach(value, isPress, what ~= "Touch")
		return point or fail(what, why), at + 1
	end
	local x, y = tonumber(value), tonumber(values[at + 1])
	if x and y then return Vector2.new(x, y), at + 2 end
	return fail(what, `it wants x, y or a GuiObject, not {typeof(value)}`)
end

local function press(what: string, name: string, by: Scope.Scope, at: Vector2): Press
	send(what, "SendMousePosition", at)
	send(what, "SendMouseButton", at, BUTTONS[name], true)
	local pressed = { by = by, at = at }
	buttons[name] = pressed
	seen()
	return pressed
end

local methods = {}

local function hold(what: string, name: string): Scope.Scope
	local by = user(what)
	-- An unknown item of Enum.KeyCode throws.
	local isKey, code = pcall(function(): Enum.KeyCode return (Enum.KeyCode :: any)[name] end)
	if not isKey or not code then fail(what, `no KeyCode is named "{name}"`) end
	local key = keys[name]
	if key then
		key.holders[by] = true
		return by
	end
	send(what, "SendKey", true, code)
	keys[name] = { code = code, holders = { [by] = true } }
	seen()
	return by
end

function methods.Hold(name: string)
	hold("Hold", name)
end

function methods.Release(name: string)
	if keyUp(name, user("Release")) then seen() end
end

function methods.Tap(name: string, seconds: number?)
	local by = hold("Tap", name)
	task.wait(seconds or TAP_SECONDS)
	if keyUp(name, by) then seen() end
end

function methods.Move(...: any)
	local values = { ... }
	withMouse("Move", function()
		send("Move", "SendMousePosition", (place("Move", false, values, 1)))
		pointed("Move")
	end)
end

-- Turns a view that follows the mouse: moves a locked mouse, or else drags with the right button, as in third person.
-- `x` may be a function, asked for each next move until it has none.
function methods.Turn(x: any, y: number?)
	withMouse("Turn", function(by)
		local dragged: Press? = nil
		if UserInputService.MouseBehavior == Enum.MouseBehavior.Default then
			dragged = press("Turn", "right", by, Aim.Free())
			for _ = 1, LOCK_FRAMES do
				if UserInputService.MouseBehavior ~= Enum.MouseBehavior.Default then break end
				seen()
			end
		end
		local ok, problem = pcall(function()
			if UserInputService.MouseBehavior == Enum.MouseBehavior.Default then
				fail("Turn", "this view doesn't turn: the mouse isn't locked, and the right button doesn't lock it (a menu, or a camera of the game's own)")
			end
			local move: Vector2? = if type(x) == "function" then x() else Vector2.new(x, y or 0)
			while move do
				send("Turn", "SendMouseDelta", move)
				seen()
				move = if type(x) == "function" then x() else nil
			end
		end)
		if dragged and buttonUp("right", dragged) then seen() end
		if not ok then error(problem, 0) end
		if frozen then pointed("Turn") end
	end)
end

function methods.Click(...: any)
	local values = { ... }
	withMouse("Click", function(by)
		local at, after = place("Click", true, values, 1)
		local name = values[after] or "left"
		if not BUTTONS[name] then fail("Click", `no mouse button is named "{name}"`) end
		local pressed = press("Click", name, by, at)
		task.wait(TAP_SECONDS)
		if buttonUp(name, pressed) then pointed("Click") end
	end)
end

function methods.Drag(...: any)
	local values = { ... }
	withMouse("Drag", function(by)
		local from, second = place("Drag", true, values, 1)
		local to, after = place("Drag", false, values, second)
		local count = math.ceil(math.max(values[after] or 10, 1))
		local pressed = press("Drag", "left", by, from)
		-- The steps keep the same pace in every window: only where they start and end has to be seen.
		for step = 1, count do
			if step > 1 then task.wait() end
			-- Teardown lets go of a button whose event is still going.
			if buttons.left ~= pressed then return end
			local point = from:Lerp(to, step / count)
			local ok, problem = pcall(send, "Drag", "SendMousePosition", point)
			if not ok then
				buttonUp("left", pressed)
				error(problem, 0)
			end
			pressed.at = point
		end
		seen()
		if buttonUp("left", pressed) then pointed("Drag") end
	end)
end

-- A finger is the places it goes through, {x, y, x, y, ...}; pass a list of them for several. They touch
-- down together, move for `seconds` and lift together, so one point is a tap or a hold and two a drag.
function methods.Touch(gesture: any, seconds: number?)
	local by = user("Touch")
	local paths: { { Vector2 } } = {}
	local longest = 0
	if typeof(gesture) ~= "table" then gesture = { gesture } end
	for _, places in if typeof(gesture[1]) == "table" then gesture else { gesture } do
		local path: { Vector2 } = {}
		local index = 1
		repeat
			local point: Vector2
			point, index = place("Touch", #places == 1, places, index)
			table.insert(path, point)
		until index > #places
		longest = math.max(longest, #path)
		table.insert(paths, path)
	end

	local touching: { { id: number, press: Press } } = {}
	local function lift(): boolean
		local lifted = false
		for _, finger in touching do
			lifted = fingerUp(finger.id, finger.press) or lifted
		end
		return lifted
	end
	local function sendOrLift(id: number, state: Enum.UserInputState, at: Vector2)
		local ok, problem = pcall(send, "Touch", "SendTouch", id, state, at)
		if ok then return end
		if lift() then seen() end
		error(problem, 0)
	end
	for _, path in paths do
		local id = 1
		while fingers[id] do
			id += 1
		end
		sendOrLift(id, Enum.UserInputState.Begin, path[1])
		local pressed = { by = by, at = path[1] }
		fingers[id] = pressed
		table.insert(touching, { id = id, press = pressed })
	end

	seen()

	local length = seconds or (if longest > 1 then SWIPE_SECONDS else TAP_SECONDS)
	local started = os.clock()
	local progress = 0
	while progress < 1 do
		task.wait()
		progress = if length > 0 then math.min((os.clock() - started) / length, 1) else 1
		for index, path in paths do
			local id, pressed = touching[index].id, touching[index].press
			-- Teardown lifts a finger whose event is still going.
			if #path == 1 or fingers[id] ~= pressed then continue end
			local along = progress * (#path - 1)
			local leg = math.min(math.floor(along) + 1, #path - 1)
			local at = path[leg]:Lerp(path[leg + 1], along - leg + 1)
			sendOrLift(id, Enum.UserInputState.Change, at)
			pressed.at = at
		end
	end
	if lift() then pointed("Touch") end
end

function methods.Type(text: string)
	user("Type")
	send("Type", "SendTextInput", text)
	seen()
end

function methods.Scroll(...: any)
	local values = { ... }
	withMouse("Scroll", function()
		local at, after = place("Scroll", false, values, 1)
		send("Scroll", "SendPointerAction", at, { Wheel = values[after] })
		pointed("Scroll")
	end)
end

local Input: any = {}
EitherWay(Input, methods, Input)
-- Lib/Play adds to it.
return Input
