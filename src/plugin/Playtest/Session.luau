--!strict

-- This window's playtest, from the edit session's side.
--
-- The Gizmo server keeps the playtest itself: what's attached, how old it is, whether it's over. This
-- presses Studio's buttons and reports the one thing only the window can see, which is when a test ends.

local Bridge = require(script.Parent.Parent.Bridge)

-- Longer than the server's own limits, so its explanation arrives rather than a timeout.
local STOP_TIMEOUT = 60

local Session = {}

-- True until a test this session started is over.
local ours = false

local function service(): any
	return game:GetService("StudioTestService")
end

-- Describes the running playtest, or returns nil when there isn't one.
function Session.Running(): string?
	local status = Bridge.Test("status")
	return if status then status.running else nil
end

function Session.IsRunning(): boolean
	return Session.Running() ~= nil
end

-- Returns why not, when the server and `clients` clients never came up.
function Session.Await(clients: number, timeout: number): string?
	local peers, problem = Bridge.Test("await", { clients = clients, timeoutMs = timeout * 1000 }, timeout + 5)
	if not peers then
		return problem
	end
	return if peers.ready then nil else peers.reason
end

function Session.Start(players: number): string?
	local test, refused = Bridge.Test("start")
	if not test then
		return refused
	end

	local failure: string? = nil
	Bridge.SetTest(test.id)
	ours = true
	task.spawn(function()
		local studio = service()
		local args = { gizmo = { linkId = Bridge.Connection().sessionId, testId = test.id } }
		local ok, problem
		if players <= 1 then
			ok, problem = pcall(studio.ExecutePlayModeAsync, studio, args)
		else
			ok, problem = pcall(studio.ExecuteMultiplayerTestAsync, studio, players, args)
		end
		if ok then
			while not studio.EditModeActive do
				task.wait()
			end
		else
			failure = `Studio couldn't start the playtest: {problem}`
		end
		ours = false
		Bridge.SetTest(nil)
		-- Anyone still waiting for this test to come up hears it now rather than timing out.
		Bridge.Test("ended", { id = test.id, reason = failure })
	end)
	return failure
end

function Session.Stop(): string?
	local outcome, problem = Bridge.Test("stop", nil, STOP_TIMEOUT)
	return if outcome then outcome.problem else problem
end

-- A solo test someone started by hand reports nothing either, but Studio returns to Edit mode after it.
function Session.Watch()
	local studio = service()
	studio:GetPropertyChangedSignal("EditModeActive"):Connect(function()
		if studio.EditModeActive and not ours then
			Bridge.Test("ended")
		end
	end)
end

return Session
