--!strict

-- Takes every picture, in edit and in a running client. CaptureService writes each to disk as a PNG, which the Tart server
-- finds by when it was asked for and written.
--
-- Measured in Studio 0.752, drawing 15 frames a second and 60 alike: a picture shows the next frame drawn after it was
-- asked for, and another can follow three frames later. One asked for sooner waits its turn, and is lost without a word
-- after six frames. So nothing is asked for before Studio can take it at once, and it's known which frame each one shows.

local CaptureService = game:GetService("CaptureService")
local RunService = game:GetService("RunService")

local Deadline = require(script.Parent.Parent.Exec.Deadline)
local Drawn = require(script.Parent.Parent.Exec.Drawn)

local BINDING = "TartShutter"
-- Before anything the game does in a frame, so that whatever is asked for after it shows the next one.
local FIRST_IN_FRAME = Enum.RenderPriority.First.Value - 1000
local FRAMES_APART = 3
local LOST_SECONDS = 5
local LOOK_SECONDS = 0.25

export type Exposure = {
	withUi: boolean,
	holders: number,
	-- When the frame it shows was drawn, on os.clock.
	drawnAt: number?,
	-- When it was asked for and on disk, as Unix milliseconds.
	asked: number?,
	written: number?,
	problem: string?,
	-- Opened once it is written or can't be.
	waiting: { Deadline.Gate },
}

local Shutter = { FRAMES_APART = FRAMES_APART }

local waiting: { Exposure } = {}
-- Shown by the next frame.
local pressed: { Exposure } = {}
local isBound = false
local frame = 0
-- When the last one was drawn, or this began to look.
local sawAt = 0
-- The first frame that can be in another picture.
local free = 0

local function now(): number
	return DateTime.now().UnixTimestampMillis
end

local function press(exposure: Exposure)
	free = frame + 1 + FRAMES_APART
	table.insert(pressed, exposure)
	exposure.asked = now()
	local ok, problem = pcall(function()
		CaptureService:TakeScreenshotCaptureAsync(function(result: Enum.ScreenshotCaptureResult)
			if result == Enum.ScreenshotCaptureResult.Success then
				exposure.written = now()
			else
				exposure.problem = `Studio couldn't take the picture: {result.Name}`
			end
			for _, gate in exposure.waiting do
				gate.Open()
			end
		end, { UICaptureMode = if exposure.withUi then Enum.UICaptureMode.All else Enum.UICaptureMode.None })
	end)
	if not ok then exposure.problem = tostring(problem) end
end

local function unbind()
	if not isBound then return end
	isBound = false
	RunService:UnbindFromRenderStep(BINDING)
end

local function onFrame()
	frame += 1
	sawAt = os.clock()
	for _, exposure in pressed do
		exposure.drawnAt = os.clock()
	end
	table.clear(pressed)
	if frame + 1 < free then return end
	if waiting[1] then press(table.remove(waiting, 1) :: Exposure) else unbind() end
end

-- Whether a picture asked for now shows the next frame.
function Shutter.IsFree(): boolean
	return frame + 1 >= free and #waiting == 0
end

-- Whether pictures wait for a frame that Studio doesn't draw.
function Shutter.IsStuck(): boolean
	return isBound and os.clock() - sawAt > LOST_SECONDS
end

-- Takes a picture of the next frame Studio can. Never yields. Whoever asks for the same frame gets the same picture, and
-- each gives it back with Drop.
function Shutter.Ask(withUi: boolean): Exposure
	for _, list in { pressed, waiting } do
		for _, exposure in list do
			if exposure.withUi ~= withUi then continue end
			exposure.holders += 1
			return exposure
		end
	end
	local exposure: Exposure = { withUi = withUi, holders = 1, waiting = {} }
	if Shutter.IsFree() then press(exposure) else table.insert(waiting, exposure) end
	if not isBound then
		isBound = true
		sawAt = os.clock()
		RunService:BindToRenderStep(BINDING, FIRST_IN_FRAME, onFrame)
	end
	return exposure
end

-- Nobody counts frames while there is no binding. One dropped before it was drawn leaves some uncounted, so the next one
-- waits as if none had passed.
function Shutter.Drop(exposure: Exposure)
	exposure.holders -= 1
	if exposure.holders > 0 then return end
	for _, list in { pressed, waiting } do
		local index = table.find(list, exposure)
		if index then table.remove(list, index) end
	end
	if #pressed > 0 or #waiting > 0 or not isBound then return end
	if frame + 1 < free then free = frame + 1 + FRAMES_APART end
	unbind()
end

local function waitFor(exposure: Exposure, deadline: Deadline.Deadline, isDone: () -> boolean, wait: () -> ()): string?
	local limit = Deadline.Within(deadline, LOST_SECONDS + 1)
	while not exposure.problem and not isDone() do
		if not exposure.drawnAt and Shutter.IsStuck() then
			exposure.problem = Drawn.FROZEN
			break
		end
		if Deadline.Passed(limit) then
			if Deadline.Passed(deadline) then return `it stopped {Deadline.Spent(deadline)}` end
			exposure.problem = "Studio never delivered the picture"
			break
		end
		wait()
	end
	return exposure.problem
end

-- Yield until the frame it shows was drawn, or until it's on disk. Return what went wrong, if anything did.
function Shutter.UntilDrawn(exposure: Exposure, deadline: Deadline.Deadline): string?
	return waitFor(exposure, deadline, function()
		return exposure.drawnAt ~= nil
	end, function()
		RunService.Heartbeat:Wait()
	end)
end

function Shutter.UntilWritten(exposure: Exposure, deadline: Deadline.Deadline): string?
	local gate = Deadline.Gate()
	table.insert(exposure.waiting, gate)
	return waitFor(exposure, deadline, function()
		return exposure.written ~= nil
	end, function()
		gate.Wait(Deadline.Within(deadline, LOOK_SECONDS))
	end)
end

return Shutter
