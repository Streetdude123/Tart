--!strict

-- What code sees as `tart.Shot` and `tart.Film`: pictures of what the player sees, taken by the code that knows the moment.
-- All of one call end up on one sheet. The game's VM asks the plugin's, which holds them, within the same frame.

local HttpService = game:GetService("HttpService")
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
local LATE_SECONDS = 6
-- A window behind another draws about 15 frames a second.
local SLOW_SECONDS = 0.1

type Shot = { name: string?, at: number, exposure: any, waited: boolean }

export type Roll = {
	id: string,
	-- When the call's code began, on os.clock.
	zero: number,
	hasBegun: boolean,
	shots: { Shot },
	films: number,
	left: number,
	notes: { string },
	isOver: boolean,
	scope: Scope.Scope?,
	giveUp: () -> (),
}

local Pictures = {}

-- A closed one stays, so that code which outlives its call hears so instead of joining another's sheet.
local byScope: { [Scope.Scope]: Roll } = setmetatable({}, { __mode = "k" }) :: any
local open: { Roll } = {}

local function own(): Roll?
	local scope = Scope.Current()
	while scope do
		if byScope[scope] then return byScope[scope] end
		scope = scope.parent
	end
	return nil
end

-- A handler of a signal runs on a thread that belongs to no call, so it counts for the one that is open.
local function current(what: string): Roll
	if RunService:IsRunning() and not RunService:IsClient() then
		error(`tart.{what}: a server has no view to picture; call it on a client`, 0)
	end
	local roll = own() or open[#open]
	if not roll then error(`tart.{what} works in run_luau, playtest's run and run_timeline`, 0) end
	if roll.isOver then error(`tart.{what}: the call this code is from has ended`, 0) end
	return roll
end

local function take(roll: Roll, name: string?): Shot?
	if #roll.shots >= MOST then
		roll.left += 1
		return nil
	end
	local exposure = Shutter.Ask(true)
	local shot: Shot = { name = name, at = os.clock(), exposure = exposure, waited = exposure.asked == nil }
	table.insert(roll.shots, shot)
	return shot
end

function Pictures.Shot(label: any?)
	if Host.Ask then return Host.Ask("Pictures", "Shot", if label == nil then nil else tostring(label)) end
	local roll = current("Shot")
	local name: string? = if label == nil then nil else string.sub(tostring(label), 1, LONGEST_NAME)
	if View.IsPosed() then
		table.insert(roll.notes, `{name or "a shot"} wasn't taken: capture_view had the camera`)
		return
	end
	take(roll, name)
end

local function film(roll: Roll, seconds: number, count: number)
	local started = os.clock()
	local step = if count > 1 then seconds / (count - 1) else 0
	local index, taken = 0, 0
	local first, last = nil :: Shot?, nil :: Shot?
	while index < count and not roll.isOver do
		local now = os.clock()
		if Shutter.IsStuck() then break end
		if now - started >= index * step and Shutter.IsFree() and not View.IsPosed() then
			local shot = take(roll, nil)
			if not shot then break end
			first, last = first or shot, shot
			taken += 1
			index = math.max(index + 1, if step > 0 then (now - started) // step + 1 else 0)
		end
		if index < count then RunService.Heartbeat:Wait() end
	end
	if index < count and roll.isOver then
		table.insert(roll.notes, `the film ended after {string.format("%.1f", os.clock() - started)}s of {seconds}s, with the call`)
	elseif index >= count and taken < count and first and last then
		local apart = if taken > 1 then (last.at - first.at) / (taken - 1) else seconds
		table.insert(roll.notes, `filmed {taken} of {count}: Studio takes a picture every {Shutter.FRAMES_APART} frames, here {string.format("%.2f", apart)}s apart`
			.. (if apart > SLOW_SECONDS then "; it draws faster with its window in front" else ""))
	end
end

function Pictures.Film(seconds: any, count: any?)
	if Host.Ask then return Host.Ask("Pictures", "Film", seconds, count) end
	local roll = current("Film")
	if type(seconds) ~= "number" or not (seconds > 0 and seconds <= LONGEST_FILM) then
		error(`tart.Film takes how many seconds to film, up to {LONGEST_FILM}, not {seconds}`, 0)
	end
	local wanted: any = if count == nil then FILM_PICTURES else count
	if type(wanted) ~= "number" or not (wanted >= 1 and wanted <= MOST) then
		error(`tart.Film takes 1 to {MOST} pictures, not {wanted}`, 0)
	end
	roll.films += 1
	local function run()
		film(roll, seconds, math.floor(wanted))
		roll.films -= 1
	end
	if roll.scope then Scope.Spawn(roll.scope, run) else task.spawn(run) end
end

-- The clock on the pictures starts here, the first time. Returns whether this was it.
function Pictures.Begin(): boolean
	if Host.Ask then return Host.Ask("Pictures", "Begin") end
	local roll = own()
	if not roll or roll.hasBegun then return false end
	roll.hasBegun = true
	roll.zero = os.clock()
	return true
end

-- Waits for the call's films, which end at once when its code failed, and until the last picture was drawn.
function Pictures.Rest(sent: Deadline.Sent?, hasFailed: boolean)
	if Host.Ask then return Host.Ask("Pictures", "Rest", sent, hasFailed) end
	local roll = own()
	if not roll then return end
	roll.isOver = hasFailed
	local limit = Deadline.Receive(sent, Scope.Deadline())
	while roll.films > 0 and not Deadline.Passed(limit) do
		RunService.Heartbeat:Wait()
	end
	for _, shot in table.clone(roll.shots) do
		Shutter.UntilDrawn(shot.exposure, limit)
	end
end

-- Names a sheet.
function Pictures.NewId(): string
	return (string.sub((string.gsub(HttpService:GenerateGUID(false), "-", "")), 1, 12))
end

-- For the call this runs in. `id` names a sheet that others add to.
function Pictures.Open(id: string?): Roll
	local roll: Roll = {
		id = id or Pictures.NewId(),
		zero = os.clock(),
		hasBegun = false,
		shots = {},
		films = 0,
		left = 0,
		notes = {},
		isOver = false,
		scope = Scope.Current(),
	} :: any
	if roll.scope then byScope[roll.scope] = roll end
	table.insert(open, roll)
	roll.giveUp = Scope.Owe(function()
		roll.isOver = true
		local index = table.find(open, roll)
		if index then table.remove(open, index) end
		for _, shot in roll.shots do
			Shutter.Drop(shot.exposure)
		end
	end)
	return roll
end

local function develop(roll: Roll)
	local frames: { any } = {}
	local byExposure: { [any]: any } = {}
	local problems: { [string]: number } = {}
	local late: { string } = {}
	local limit = Deadline.Within(Scope.Deadline(), LATE_SECONDS)
	for _, shot in roll.shots do
		local exposure = shot.exposure
		local known = byExposure[exposure]
		local problem = if known then nil else Shutter.UntilReady(exposure, limit)
		if problem then
			problems[problem] = (problems[problem] or 0) + 1
			continue
		end
		if shot.waited then table.insert(late, `{shot.name or "one"} {math.round((exposure.drawnAt - shot.at) * 1000)}ms`) end
		if known then
			known.name = if known.name and shot.name then `{known.name}, {shot.name}` else known.name or shot.name
			continue
		end
		byExposure[exposure] = { name = shot.name, at = exposure.drawnAt - roll.zero, asked = exposure.asked, ready = exposure.ready }
		table.insert(frames, byExposure[exposure])
	end
	for problem, count in problems do
		if problem == Drawn.FROZEN then problem = View.WhyFrozen() end
		table.insert(roll.notes, if count > 1 then `{count} pictures failed: {problem}` else `a picture failed: {problem}`)
	end
	if #late > 0 then
		table.insert(roll.notes, `shown late, as Studio takes a picture every {Shutter.FRAMES_APART} frames: {table.concat(late, ", ")}`)
	end
	if roll.left > 0 then table.insert(roll.notes, `{roll.left} more weren't taken: a call can have {MOST}`) end
	if #frames == 0 and #roll.notes == 0 then return end
	local sheet = { batchId = roll.id, notes = roll.notes, player = Bridge.Connection().player }
	local problem = Filing.File(sheet, frames)
	if problem then
		table.insert(roll.notes, problem)
		Filing.File(sheet, {})
	end
end

-- Has every picture picked up, and returns the tool's `job` when there are any. A film that is still going ends here.
function Pictures.Close(roll: Roll): { [string]: any }?
	roll.isOver = true
	-- They look once a frame.
	while roll.films > 0 and not Deadline.Passed(Scope.Deadline()) do
		RunService.Heartbeat:Wait()
	end
	local hasAny = #roll.shots > 0 or #roll.notes > 0 or roll.left > 0
	if hasAny and not Deadline.Passed(Scope.Deadline()) then develop(roll) end
	roll.giveUp()
	return if hasAny then { batchId = roll.id } else nil
end

return Pictures
