--!strict

-- What code sees as `tart.Shot` and `tart.Film`: pictures of what the player sees, taken by the code that knows the moment.
-- Whatever tool runs the code, they end up on one sheet, which the server puts in the reply to the agent's own call. The
-- game's VM asks the plugin's, which takes them, within the same frame.

local RunService = game:GetService("RunService")

local Bridge: any = require(script.Parent.Parent.Bridge)
local Deadline = require(script.Parent.Parent.Exec.Deadline)
local Drawn = require(script.Parent.Parent.Exec.Drawn)
local Host: any = require(script.Parent.Parent.Exec.Host)
local Scope = require(script.Parent.Parent.Exec.Scope)
local Filing: any = if Host.Ask then nil else require(script.Parent.Parent.Capture.Filing)
local Shutter: any = if Host.Ask then nil else require(script.Parent.Parent.Capture.Shutter)
local View: any = if Host.Ask then nil else require(script.Parent.Parent.Capture.View)

-- As many as a vision model can still read on one sheet.
local MOST = 24
local FILM_PICTURES = 12
local LONGEST_FILM = 60
local LONGEST_NAME = 40
-- A window behind another draws about 15 frames a second.
local SLOW_SECONDS = 0.1

type Shot = { name: string?, zero: number, exposure: any, isFiled: boolean, problem: string? }
type Film = { isOver: boolean }

-- What one call into this DataModel took. Its times count from when the code that took the first one began.
type Roll = {
	zero: number,
	scope: Scope.Scope,
	shots: { Shot },
	films: { [Film]: boolean },
	-- Shots that had to wait for their picture, and when they were asked for, on os.clock.
	waited: { { name: string?, at: number, exposure: any } },
	left: number,
	notes: { string },
	-- The ScreenGuis that were off in every shot.
	off: { [string]: true }?,
}

local Pictures = {}

local rolls: { [Scope.Scope]: Roll } = {}
local tended: { [Scope.Scope]: boolean } = setmetatable({}, { __mode = "k" }) :: any

local function hold(roll: Roll)
	for film in roll.films do
		film.isOver = true
	end
	-- They look once a frame.
	while next(roll.films) and not Deadline.Passed(Scope.Deadline()) do
		RunService.Heartbeat:Wait()
	end
end

local function isFiled(roll: Roll): boolean
	for _, shot in roll.shots do
		if not shot.isFiled then return false end
	end
	return true
end

-- Has every picture on the sheet before the call answers, and says there what went wrong.
local function finish(roll: Roll)
	hold(roll)
	while not isFiled(roll) do
		if Deadline.Passed(Scope.Deadline()) then return end
		RunService.Heartbeat:Wait()
	end

	local problems: { [string]: number } = {}
	for _, shot in roll.shots do
		local problem = shot.problem
		if problem then problems[problem] = (problems[problem] or 0) + 1 end
	end
	for problem, count in problems do
		if problem == Drawn.FROZEN then problem = View.WhyFrozen() end
		table.insert(roll.notes, if count > 1 then `{count} pictures failed: {problem}` else `a picture failed: {problem}`)
	end
	local late: { string } = {}
	for _, asked in roll.waited do
		local drawnAt: number? = asked.exposure.drawnAt
		if drawnAt then table.insert(late, `{asked.name or "one"} {math.round((drawnAt - asked.at) * 1000)}ms`) end
	end
	if #late > 0 then
		table.insert(roll.notes, `shown late, as Studio takes a picture every {Shutter.FRAMES_APART} frames: {table.concat(late, ", ")}`)
	end
	if roll.left > 0 then table.insert(roll.notes, `{roll.left} more weren't taken: a call can have {MOST}`) end
	local off: string? = if roll.off then View.SaySwitchedOff(roll.off) else nil
	if off then table.insert(roll.notes, off) end
	if #roll.notes > 0 then Bridge.Post({ kind = "picture_notes", notes = roll.notes }) end
end

local function rollOf(call: Scope.Scope, elapsed: number): Roll
	if rolls[call] then return rolls[call] end
	local roll: Roll = { zero = os.clock() - elapsed, scope = call, shots = {}, films = {}, waited = {}, left = 0, notes = {} }
	rolls[call] = roll
	Scope.Linger(call, function()
		finish(roll)
	end)
	Scope.Within(call, function()
		Scope.Cleanup(function()
			rolls[call] = nil
			for _, shot in roll.shots do
				Shutter.Drop(shot.exposure)
			end
		end)
	end)
	return roll
end

local function open(elapsed: number): Roll
	return rollOf(Scope.Outermost() :: Scope.Scope, elapsed)
end

-- Returns whether there was room for it.
local function take(roll: Roll, name: string?): boolean
	if #roll.shots >= MOST then
		roll.left += 1
		return false
	end
	local exposure = Shutter.Ask(true)
	if not exposure.asked then table.insert(roll.waited, { name = name, at = os.clock(), exposure = exposure }) end
	local last: Shot? = roll.shots[#roll.shots]
	if last and last.exposure == exposure then
		Shutter.Drop(exposure)
		last.name = if last.name and name then `{last.name}, {name}` else last.name or name
		return true
	end
	local off: { [string]: true } = View.SwitchedOff()
	for name in roll.off or {} do
		if not off[name] then (roll.off :: any)[name] = nil end
	end
	roll.off = roll.off or off
	local shot: Shot = { name = name, zero = roll.zero, exposure = exposure, isFiled = false }
	table.insert(roll.shots, shot)
	Scope.Spawn(roll.scope, function()
		shot.problem = Filing.File(exposure, shot)
		shot.isFiled = true
	end)
	return true
end

function Pictures.TakeShot(elapsed: number, name: string?)
	local roll = open(elapsed)
	if View.IsPosed() then
		table.insert(roll.notes, `{name or "a shot"} wasn't taken: capture_view had the camera`)
		return
	end
	take(roll, name)
end

local function record(roll: Roll, film: Film, seconds: number, count: number)
	local started = os.clock()
	local step = if count > 1 then seconds / (count - 1) else 0
	local index, taken = 0, 0
	local first, last = started, started
	while index < count and not film.isOver do
		local now = os.clock()
		if Shutter.IsStuck() then break end
		if now - started >= index * step and Shutter.IsFree() and not View.IsPosed() then
			if not take(roll, nil) then
				roll.left += count - index - 1
				break
			end
			if taken == 0 then first = now end
			last = now
			taken += 1
			index = math.max(index + 1, if step > 0 then (now - started) // step + 1 else 0)
		end
		if index < count then RunService.Heartbeat:Wait() end
	end
	if index < count and film.isOver then
		table.insert(roll.notes, `the film ended after {string.format("%.1f", os.clock() - started)}s of {seconds}s, with the call`)
	elseif index >= count and taken < count and taken > 0 then
		local apart = if taken > 1 then (last - first) / (taken - 1) else seconds
		table.insert(roll.notes, `filmed {taken} of {count}: Studio takes a picture every {Shutter.FRAMES_APART} frames, here {string.format("%.2f", apart)}s apart`
			.. (if apart > SLOW_SECONDS then "; it draws faster with its window in front" else ""))
	end
end

function Pictures.TakeFilm(elapsed: number, seconds: number, count: number)
	local roll = open(elapsed)
	local film: Film = { isOver = false }
	roll.films[film] = true
	Scope.Spawn(roll.scope, function()
		record(roll, film, seconds, count)
		roll.films[film] = nil :: any
	end)
end

-- Waits for the films, which end at once when the code failed, and until the last picture was drawn.
function Pictures.Rest(sent: Deadline.Sent?, hasFailed: boolean)
	local roll = open(0)
	local limit = Deadline.Receive(sent, Scope.Deadline())
	if hasFailed then hold(roll) end
	while next(roll.films) and not Deadline.Passed(limit) do
		RunService.Heartbeat:Wait()
	end
	for _, shot in table.clone(roll.shots) do
		Shutter.UntilDrawn(shot.exposure, limit)
	end
end

local function ask(method: string, ...: any)
	if Host.Ask then Host.Ask("Pictures", method, ...) else (Pictures :: any)[method](...) end
end

-- Has the plugin do it for the code this is called from, whose own clean-up then waits until it's in the picture.
local function request(what: string, ...: any)
	if RunService:IsRunning() and not RunService:IsClient() then
		error(`tart.{what}: a server has no view to picture; call it on a client`, 0)
	end
	local code = Scope.Code()
	if not code then error(`tart.{what} is for code that a call runs, and none is running any`, 0) end
	if code.ended then error(`tart.{what}: the call this code is from has ended`, 0) end
	if not tended[code] then
		tended[code] = true
		Scope.Linger(code, function(hasFailed: boolean)
			ask("Rest", Deadline.Send(code.deadline), hasFailed)
		end)
	end
	Scope.Within(code, ask, `Take{what}`, os.clock() - code.began :: number, ...)
end

-- Says something, because code tends to return it or join it to a text.
function Pictures.Shot(label: any?): string
	request("Shot", if label == nil then nil else string.sub(tostring(label), 1, LONGEST_NAME))
	return "[picture]"
end

function Pictures.Film(seconds: any, count: any?)
	if type(seconds) ~= "number" or not (seconds > 0 and seconds <= LONGEST_FILM) then
		error(`tart.Film takes how many seconds to film, up to {LONGEST_FILM}, not {seconds}`, 0)
	end
	local wanted: any = if count == nil then FILM_PICTURES else count
	if type(wanted) ~= "number" or not (wanted >= 1 and wanted <= MOST) then
		error(`tart.Film takes 1 to {MOST} pictures, not {wanted}`, 0)
	end
	request("Film", seconds, math.floor(wanted))
end

return Pictures
