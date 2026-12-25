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

local MAX_PLAYERS = 8

export type Launch = {
	-- 1 when nothing says otherwise.
	players: number?,
	-- What it is played under.
	wanted: Conditions.Wanted?,
	-- Whether errors are to come with their variables.
	variables: boolean?,
	-- false for a caller that doesn't need the game to be playable.
	ready: boolean?,
	-- The caller has done Session.Refresh, before it read the scripts.
	refreshed: boolean?,
	-- Changes the place for the test, right before Studio copies it and with no other test about to. Returns why there
	-- is to be no test after all.
	prepare: (() -> string?)?,
	-- Runs once, as soon as Studio has its copy or won't take one. Returns what went wrong.
	copied: (() -> string?)?,
	-- Runs when the test ends, or when Studio wouldn't start it.
	over: (() -> ())?,
}

export type Launched = {
	-- Whether the test is there, which it can be after a problem too.
	open: boolean,
	players: number,
	problem: string?,
	-- The client that a call which names none reaches.
	player: number?,
	noVariables: string?,
}

type Test = {
	id: string,
	launch: Launch,
	players: number,
	wanted: Conditions.Wanted,
	-- Why Studio wouldn't start it.
	refused: string?,
	-- Whether somebody asked for its end here.
	isStopped: boolean?,
}

-- Studio takes seconds to open a test's processes, so one that is over sooner never had any.
local NEVER_BEGAN_SECONDS = 0.5
local MOST_TRIES = 3

-- The test started here that is still going.
local current: Test? = nil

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

-- Waits for the server, `clients` clients and every client in `named`, and nothing more. Returns why not when they never
-- came up, else the number of the client that a call which names none reaches.
function Session.Await(clients: number, named: { number }?): (string?, number?)
	local peers, problem = Bridge.Test("await", { clients = clients, named = named })
	if not peers then return problem, nil end
	if not peers.connected then return peers.reason, nil end
	return nil, peers.player
end

-- For a test that takes the place of the running one: whatever `launch` leaves open is as it was in that.
function Session.Like(launch: Launch): Launch
	local was: Launch = if current then current.launch else {}
	local wanted, wantedThen = launch.wanted or {}, was.wanted or {}
	local like = table.clone(launch)
	like.players = launch.players or was.players
	if launch.variables == nil then like.variables = was.variables end
	like.wanted = { lag = wanted.lag or wantedThen.lag, device = wanted.device or wantedThen.device }
	return like
end

-- Has errors in the test that was just started read with their variables, or says why not. Afterwards the break mode is
-- set to never, which must be what the person had. Not with more players: their processes don't take the mode over, and
-- one that joins late would freeze.
local function readVariables(test: Test): string?
	if test.players > 1 then return "only tests with one player can show them" end
	-- Asked while the test comes up, since it takes a third of a second.
	local chosen, problem = Bridge.Test("breakMode")
	if not chosen then return problem end
	if chosen.mode == "other" then return "Studio is set to break on errors" end
	if chosen.mode ~= "never" then return "Studio's break on errors setting can't be read here" end
	local missing = Session.Await(1)
	if missing then return missing end
	if current ~= test then return "the playtest ended" end
	if Crashes.Watch() then return nil end
	return if current == test then "the debugger can't be used" else "the playtest ended"
end

-- Has a window that Tart opened hold its files as they are now. Before anyone reads a script for the test, or its lines.
-- Returns why the test would play old ones, when they can't be read; what couldn't be brought over the reply says.
function Session.Refresh(): string?
	local _, problem = Bridge.Test("refresh")
	return problem
end

-- Plays a test until it's over. A late word of the last one can make Studio end a multiplayer test in the moment it starts
-- ("Received context change with no child process remaining" in its log), and nothing has been opened then.
local function play(test: Test): (boolean, any)
	local studio = service()
	-- The test's server finds it with GetTestArgs. See Attach.luau.
	local args = { tart = test.id }
	if test.players <= 1 then return pcall(studio.ExecutePlayModeAsync, studio, args) end
	local ok: boolean, problem: any = true, nil
	for _ = 1, MOST_TRIES do
		local startedAt = os.clock()
		ok, problem = pcall(studio.ExecuteMultiplayerTestAsync, studio, test.players, args)
		if not ok or test.isStopped or os.clock() - startedAt > NEVER_BEGAN_SECONDS then break end
		task.wait(NEVER_BEGAN_SECONDS)
	end
	return ok, problem
end

local function begin(launch: Launch, players: number): (Test?, string?)
	local wanted = launch.wanted or {}
	local stale: string? = if launch.refreshed then nil else Session.Refresh()
	if stale then return nil, stale end
	local given, refused = Bridge.Test("start", { players = players, variables = launch.variables })
	if not given then return nil, refused end

	local failure = if Deadline.Passed(Scope.Deadline())
		then "the call was over before its playtest started"
		else Conditions.Before(players, wanted)
	if not failure and launch.prepare then failure = launch.prepare() end
	if failure then
		Loans.ReturnAll()
		Bridge.Test("ended", { id = given.id, reason = failure })
		return nil, failure
	end
	local test: Test = { id = given.id, launch = launch, players = players, wanted = wanted }
	current = test
	Bridge.SetTest(test.id)
	Scope.SetTest(test.id)
	task.spawn(function()
		local studio = service()
		local ok, problem = play(test)
		if ok then
			while not studio.EditModeActive do
				task.wait()
			end
		else
			test.refused = `Studio couldn't start the playtest: {problem}`
		end
		current = nil
		Crashes.Stop()
		Loans.ReturnAll()
		if launch.over then launch.over() end
		Bridge.SetTest(nil)
		-- Anyone still waiting for this test to come up hears it now rather than timing out.
		Bridge.Test("ended", { id = test.id, reason = test.refused })
	end)
	return if test.refused then nil else test, test.refused
end

-- Returns once the test has its own copy of the place, or once it's clear there won't be one, and why.
local function untilCopied(): string?
	local linked, settled = false, false
	local problem: string? = nil
	local connection: RBXScriptConnection? = nil
	-- The first sign of a new test in this window, well before its server reaches Tart's.
	pcall(function()
		connection = (game:GetService("PluginConnectionService" :: any) :: any).Connected:Connect(function(link: any)
			if link.Type == (Enum :: any).PluginConnectionTargetType.Test then linked = true end
		end)
	end)
	Scope.Task.spawn(function()
		problem = Session.Await(0)
		settled = true
	end)
	while not linked and not settled do
		task.wait()
	end
	if connection then connection:Disconnect() end
	return problem
end

local function untilPlayable(test: Test, ready: boolean?): (string?, number?)
	local missing, player = Session.Await(test.players)
	if missing then return missing, nil end
	local problem = Conditions.After(test.players, test.wanted)
	if problem then
		Session.Stop()
		return `{problem}, so it was stopped`, nil
	end
	if ready == false then return nil, player end
	local answer, unanswered = Bridge.Test("ready")
	return if answer then answer.problem else unanswered, player
end

-- Starts a playtest and returns once it can be played, or why it can't be. The one way to start one.
function Session.Launch(launch: Launch): Launched
	local players = math.clamp(launch.players or 1, 1, MAX_PLAYERS)
	local test, refused = begin(launch, players)
	local problem: string? = nil
	if launch.copied then
		if test then problem = untilCopied() end
		problem = launch.copied() or problem
	end
	if not test then return { open = false, players = players, problem = problem or refused } end

	local player: number?, noVariables: string? = nil, nil
	if not problem then
		noVariables = if launch.variables then readVariables(test) else nil
		problem, player = untilPlayable(test, launch.ready)
	end
	if Deadline.Cancelled(Scope.Deadline()) then
		Session.Stop()
		problem = problem or "the call was cancelled"
	end
	if not problem then return { open = true, players = players, player = player, noVariables = noVariables } end
	if test.refused then return { open = false, players = players, problem = test.refused } end
	return { open = Session.IsRunning(), players = players, problem = `the playtest started, but {problem}`, noVariables = noVariables }
end

function Session.Stop(): string?
	-- The ones set here are in the running test too.
	Breakpoints.ClearAll()
	if current then current.isStopped = true end
	local outcome, problem = Bridge.Test("stop")
	return if outcome then outcome.problem else problem
end

-- For whoever started a playtest: a cancelled call leaves nobody to use it.
function Session.EndIfCancelled()
	if Deadline.Cancelled(Scope.Deadline()) then Session.Stop() end
end

return Session
