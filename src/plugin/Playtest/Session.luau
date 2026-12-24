--!strict

-- This window's playtest, from the edit session's side.
--
-- The Tart server keeps the playtest itself: what's attached, how old it is, whether it's over. This
-- presses Studio's buttons and reports the one thing only the window can see, which is when a test ends.

local Breakpoints = require(script.Parent.Breakpoints)
local Bridge = require(script.Parent.Parent.Bridge)
local Crashes = require(script.Parent.Crashes)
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

-- Waits for the server, `clients` clients and every client in `named`. Returns why not when they never came up, else the
-- number of the client that a call which names none reaches.
function Session.Await(clients: number, named: { number }?): (string?, number?)
	local peers, problem = Bridge.Test("await", { clients = clients, named = named })
	if not peers then
		return problem, nil
	end
	return if peers.ready then nil else peers.reason, peers.player
end

-- Has every DataModel of the test listen for errors, this one too since the break mode is everyone's, then its server
-- turn it on. Someone who can't be reached leaves it off, and so does a person who chose to break on errors: afterwards it
-- is set to never, which must be what they had.
local function watchCrashes(players: number, isOver: () -> boolean)
	local peers = Bridge.Test("await", { clients = players })
	if not peers or not peers.ready or isOver() then return end
	local chosen = Bridge.Test("breakMode")
	if not chosen or chosen.mode ~= "never" or isOver() or not Crashes.Listen() then return end
	local function watch(where: { [string]: any }): boolean
		where.action = "watch"
		local reached, result = Bridge.Invoke("peer", where)
		return reached and not result.isError and not isOver()
	end
	for player = 1, players do
		if not watch({ context = "client", player = player }) then return end
	end
	watch({ context = "server", players = players })
end

-- `over` runs when the test ends, or when Studio wouldn't start it.
function Session.Start(players: number, over: (() -> ())?): string?
	local test, refused = Bridge.Test("start", { players = players })
	if not test then
		return refused
	end

	local failure: string? = nil
	local isOver = false
	Bridge.SetTest(test.id)
	task.spawn(function()
		local studio = service()
		local ok, problem
		if players <= 1 then
			ok, problem = pcall(studio.ExecutePlayModeAsync, studio, {})
		else
			ok, problem = pcall(studio.ExecuteMultiplayerTestAsync, studio, players, {})
		end
		if ok then
			while not studio.EditModeActive do
				task.wait()
			end
		else
			failure = `Studio couldn't start the playtest: {problem}`
		end
		isOver = true
		Crashes.Stop()
		if over then over() end
		Bridge.SetTest(nil)
		-- Anyone still waiting for this test to come up hears it now rather than timing out.
		Bridge.Test("ended", { id = test.id, reason = failure })
	end)
	if not failure then
		task.spawn(watchCrashes, players, function(): boolean
			return isOver
		end)
	end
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
