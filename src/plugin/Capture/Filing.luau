--!strict

-- Has the Tart server pick up the pictures Studio wrote to disk, for one sheet.

local Bridge = require(script.Parent.Parent.Bridge)
local Scope = require(script.Parent.Parent.Exec.Scope)
local Shutter = require(script.Parent.Shutter)

-- `at` is seconds since the start of the call, for a sheet in order of time.
export type Frame = { name: string?, at: number?, asked: number, ready: number }
export type Sheet = { batchId: string, notes: { string }?, player: number? }

local FILE_TRIES = 6
local OTHERS = "other Studio windows kept taking pictures at the same moment; try again"

local Filing = {}

-- Which Studio process this is. Only the files it writes tell.
local process: string? = nil

local function ask(sheet: Sheet?, frames: { Frame }): string
	local ok, reply = Bridge.Post({
		kind = "capture_frames",
		batchId = sheet and sheet.batchId,
		notes = sheet and sheet.notes,
		player = sheet and sheet.player,
		process = process,
		frames = frames,
	})
	process = if ok then string.match(reply, "^ok:(%d+)$") or process else process
	return reply
end

-- While another Studio takes pictures at the same moments, nothing tells whose are whose.
local function identify(): string?
	for _ = 1, FILE_TRIES do
		-- Two processes shooting in step would stay in step.
		task.wait(math.random() * 0.3)
		local exposure = Shutter.Ask(true)
		local problem = Shutter.UntilReady(exposure, Scope.Deadline())
		local reply = if problem then problem else ask(nil, { { asked = exposure.asked :: number, ready = exposure.ready :: number } })
		Shutter.Drop(exposure)
		if process then return nil end
		if reply ~= "again" then return reply end
	end
	return OTHERS
end

-- Returns what went wrong, if anything did.
function Filing.File(sheet: Sheet, frames: { Frame }): string?
	local reply = ask(sheet, frames)
	if reply == "again" then
		local problem = identify()
		if problem then return problem end
		reply = ask(sheet, frames)
	end
	return if string.sub(reply, 1, 3) == "ok:" then nil else reply
end

return Filing
