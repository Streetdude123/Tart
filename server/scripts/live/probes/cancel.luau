-- Starts a tool in this DataModel the way the server does, cancels it once its code is waiting, and says how it
-- ended. It talks to the plugin's own Dispatch, because a cancelled call's reply goes to nobody.
local live = gizmo.state.live
if not live then return { missing = true } end

local MARK = "LiveCancel"
local START_SECONDS = 10
local END_SECONDS = 15
local WAIT_SECONDS = 3
local marks = game:GetService("RunService")

local WAITS = {
	wait = `task.wait({WAIT_SECONDS})`,
	request = `game:GetService("HttpService"):RequestAsync(\{ Url = "{ARGS.url}", Method = "GET" })`,
	invoke = `local f = Instance.new("BindableFunction") f.OnInvoke = function() task.wait({WAIT_SECONDS}) end f:Invoke()`,
}

local name, arguments = "mount_story", { story = "ReplicatedStorage.Stories", screenshot = false }
if ARGS.wait ~= "story" then
	name = "run_luau"
	arguments = {
		vm = ARGS.vm,
		timeoutSeconds = 60,
		code = `local marks = game:GetService("RunService") `
			.. `gizmo.OnEnd(function() marks:SetAttribute("{MARK}", "cleaned up") end) `
			.. `marks:SetAttribute("{MARK}", "waiting") {WAITS[ARGS.wait]} marks:SetAttribute("{MARK}", "went on")`,
	}
end

local function isStoryMounted(): boolean
	return game:GetService("StarterGui"):FindFirstChild("GizmoStory") ~= nil
end

local function isWaiting(): boolean
	return if name == "mount_story" then isStoryMounted() else marks:GetAttribute(MARK) == "waiting"
end

local reply: any = nil
local function send(message: any): (boolean, string?, number?)
	reply = message.result
	return true, nil, 0
end

local function untilTrue(seconds: number, isTrue: () -> boolean): boolean
	local deadline = os.clock() + seconds
	while not isTrue() do
		if os.clock() > deadline then return false end
		task.wait()
	end
	return true
end

marks:SetAttribute(MARK, nil)
local id = `live-{game:GetService("HttpService"):GenerateGUID(false)}`
live.Dispatch.Handle(send, { id = id, method = "tool/call", params = { name = name, arguments = arguments, remainingMs = 60000 } })
local started = untilTrue(START_SECONDS, function()
	return reply ~= nil or isWaiting()
end)
-- Past the line that said so, and into the wait.
task.wait(0.1)
local early = reply ~= nil
local cancelledAt = os.clock()
live.Dispatch.Handle(send, { method = "tool/cancel", params = { id = id } })
local answered = untilTrue(END_SECONDS, function()
	return reply ~= nil
end)
local seconds = os.clock() - cancelledAt
local said = if answered then reply.content[1].text else "nothing"
if string.find(said, "was stopped", 1, true) and (ARGS.wait == "wait" or ARGS.wait == "invoke") then
	-- Said to be stopped, so it must stay quiet past the end of its wait.
	task.wait(math.max(WAIT_SECONDS + 0.5 - (os.clock() - cancelledAt), 0))
end
local mark = marks:GetAttribute(MARK)
marks:SetAttribute(MARK, nil)
return {
	started = started and not early,
	said = said,
	seconds = seconds,
	mark = mark,
	mounted = isStoryMounted(),
}
