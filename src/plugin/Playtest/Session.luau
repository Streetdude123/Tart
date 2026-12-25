--!strict

-- This window's playtest, from the edit session's side.
--
-- The Tart server keeps the playtest itself: what's attached, how old it is, whether it's over. This
-- presses Studio's buttons and reports the one thing only the window can see, which is when a test ends.

local Breakpoints = require(script.Parent.Breakpoints)
local Bridge = require(script.Parent.Parent.Bridge)
local Conditions = require(script.Parent.Conditions)
local Crashes = require(script.Parent.Crashes)
local Deadline = require(script.Parent.Parent.Exec.Deadline)
local Loans = require(script.Parent.Loans)
local Scope = require(script.Parent.Parent.Exec.Scope)

local Session = {}

-- The test started here that is still going. `isSet` once all it's to be played under is. `starter` is the call that
-- started it, until that has been told whether the game can be played.
local current: { players: number, wanted: Conditions.Wanted, isSet: boolean, starter: string? }? = nil

local function service(): any
	return game:GetService("StudioTestService")
end

-- Describes the running playtest, or returns nil when there isn't one, and why when that can't be known.
function Session.Running(): (string?, string?)
	local status, problem = Bridge.Test("status")
	if status and status.running then Scope.SetTest(status.id) end
	return if status then status.running else nil, problem
end

function Session.IsRunning(): boolean
	return (Session.Running()) ~= nil
end

-- Waits until the test's server is there, and nothing more. Returns why it never came.
function Session.AwaitServer(): string?
	local peers, problem = Bridge.Test("await", { clients = 0 })
	return if not peers then problem elseif peers.ready then nil else peers.reason
end

-- Waits for the server, `clients` clients and every client in `named`. Returns why not when they never came up, else the
-- number of the client that a call which names none reaches. The first to wait has the test's conditions set, and the
-- call that started the test then waits until every side of it can be played.
function Session.Await(clients: number, named: { number }?): (string?, number?)
	local test = current
	local unset = if test and not test.isSet then test else nil
	local isStarter = test ~= nil and test.starter ~= nil and test.starter == Scope.Asked()
	local peers, problem = Bridge.Test("await", { clients = if unset or isStarter then math.max(clients, (test :: any).players) else clients, named = named })
	if not peers then return problem, nil end
	if not peers.ready then return peers.reason, nil end
	if unset and not unset.isSet then
		unset.isSet = true
		problem = Conditions.After(unset.players, unset.wanted)
		if problem then
			Session.Stop()
			return `{problem}, so it was stopped`, nil
		end
	end
	if test and isStarter then
		local answer
		answer, problem = Bridge.Test("ready")
		test.starter = nil
		if not answer or answer.problem then return problem or answer.problem, nil end
	end
	return nil, peers.player
end

-- What the test that is running is played under, for one that takes its place.
function Session.Conditions(): Conditions.Wanted?
	return if current then current.wanted else nil
end

-- Has errors in the test that was just started read with their variables, or says why not. Afterwards the break mode is
-- set to never, which must be what the person had. Not with more players: their processes don't take the mode over, and
-- one that joins late would freeze.
function Session.ReadVariables(players: number): string?
	if players > 1 then return "only tests with one player can show them" end
	local test = current
	-- Asked while the test comes up, since it takes a third of a second.
	local chosen, problem = Bridge.Test("breakMode")
	if not chosen then return problem end
	if chosen.mode == "other" then return "Studio is set to break on errors" end
	if chosen.mode ~= "never" then return "Studio's break on errors setting can't be read here" end
	local peers = Bridge.Test("await", { clients = 1 })
	if not peers or not peers.ready then return if peers then peers.reason else "the playtest can't be reached" end
	if not test or current ~= test then return "the playtest ended" end
	if Crashes.Watch() then return nil end
	return if current == test then "the debugger can't be used" else "the playtest ended"
end

-- `over` runs when the test ends, or when Studio wouldn't start it.
function Session.Start(players: number, over: (() -> ())?, variables: boolean?, wanted: Conditions.Wanted?): string?
	local test, refused = Bridge.Test("start", { players = players, variables = variables })
	if not test then
		return refused
	end

	local failure = if Deadline.Passed(Scope.Deadline())
		then "the call was over before its playtest started"
		elseif wanted then Conditions.Before(players, wanted)
		else nil
	if failure then
		Loans.ReturnAll()
		Bridge.Test("ended", { id = test.id, reason = failure })
		return failure
	end
	current = { players = players, wanted = wanted or {}, isSet = not wanted or not Conditions.HasAfter(players, wanted), starter = Scope.Asked() }
	Bridge.SetTest(test.id)
	Scope.SetTest(test.id)
	task.spawn(function()
		local studio = service()
		-- The test's server finds it with GetTestArgs. See Attach.luau.
		local args = { tart = test.id }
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
		current = nil
		Crashes.Stop()
		Loans.ReturnAll()
		if over then over() end
		Bridge.SetTest(nil)
		-- Anyone still waiting for this test to come up hears it now rather than timing out.
		Bridge.Test("ended", { id = test.id, reason = failure })
	end)
	return failure
end

function Session.Stop(): string?
	-- The ones set here are in the running test too.
	Breakpoints.ClearAll()
	local outcome, problem = Bridge.Test("stop")
	return if outcome then outcome.problem else problem
end

-- For whoever started a playtest: a cancelled call leaves nobody to use it.
function Session.EndIfCancelled()
	if Deadline.Cancelled(Scope.Deadline()) then Session.Stop() end
end

return Session
