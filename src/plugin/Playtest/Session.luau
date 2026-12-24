--!strict

-- This window's playtest, from the edit session's side.
--
-- The Gizmo server keeps the playtest itself: what's attached, how old it is, whether it's over. This
-- presses Studio's buttons and reports the one thing only the window can see, which is when a test ends.

local Bridge = require(script.Parent.Parent.Bridge)
local Deadline = require(script.Parent.Parent.Exec.Deadline)
local Scope = require(script.Parent.Parent.Exec.Scope)

local Session = {}

local function service(): any
	return game:GetService("StudioTestService")
end

-- Describes the running playtest, or returns nil when there isn't one, and why when that can't be known.
function Session.Running(): (string?, string?)
	local status, problem = Bridge.Test("status")
	return if status then status.running else nil, problem
end

function Session.IsRunning(): boolean
	return (Session.Running()) ~= nil
end

-- Returns why not, when the server and `clients` clients never came up.
function Session.Await(clients: number): string?
	local peers, problem = Bridge.Test("await", { clients = clients })
	if not peers then
		return problem
	end
	return if peers.ready then nil else peers.reason
end

function Session.Start(players: number): string?
	local test, refused = Bridge.Test("start", { players = players })
	if not test then
		return refused
	end

	local failure: string? = nil
	Bridge.SetTest(test.id)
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
		Bridge.SetTest(nil)
		-- Anyone still waiting for this test to come up hears it now rather than timing out.
		Bridge.Test("ended", { id = test.id, reason = failure })
	end)
	return failure
end

function Session.Stop(): string?
	local outcome, problem = Bridge.Test("stop")
	return if outcome then outcome.problem else problem
end

-- For whoever started a playtest: a cancelled call leaves nobody to use it.
function Session.EndIfCancelled()
	if Deadline.Cancelled(Scope.Deadline()) then Session.Stop() end
end

-- Nobody reports the end of a solo test someone started by hand, but Studio returns to Edit mode after it.
function Session.Watch()
	local studio = service()
	studio:GetPropertyChangedSignal("EditModeActive"):Connect(function()
		if studio.EditModeActive then
			Bridge.Test("ended")
		end
	end)
end

return Session
