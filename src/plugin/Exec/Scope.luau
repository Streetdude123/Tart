--!strict

-- One run of somebody's code: its deadline, the threads it started, what it wants put back, and how deep in
-- a chain of tool calls it is. Stopping it stops all of that, and its cleanup runs however it ended.
--
-- Found by thread, so a helper deep inside a snippet needs no argument to know whose time it is using.
-- Code gets Scope.Task and Scope.Coroutine as its `task` and `coroutine`, which is how its threads are known.

local Deadline = require(script.Parent.Deadline)

type Deadline = Deadline.Deadline

export type Scope = {
	deadline: Deadline,
	depth: number,
	-- The plugin's number for this run when it is in the game's VM.
	call: string?,
	-- The server's id for the call it is part of.
	asked: string?,
	-- The playtest it is about, once it has started one or looked at the one that is open.
	test: string?,
	parent: Scope?,
	children: { [Scope]: boolean },
	threads: { [thread]: boolean },
	cleanups: { { item: any } },
	-- When the agent's code in it began, on os.clock.
	began: number?,
	-- What it waits for before it cleans up, each told whether its code failed.
	lingers: { (hasFailed: boolean) -> () },
	stopped: boolean,
	ended: boolean,
	breathedAt: number,
	-- Called when the last thread it left behind has ended.
	onIdle: (() -> ())?,
}

local CLEANUP_SECONDS = 10
-- Long enough to cost a scan little, short enough that a cancel is heard soon and Studio doesn't freeze.
local WORK_SECONDS = 0.2

local Scope = {}

local byThread: { [thread]: Scope } = setmetatable({}, { __mode = "k" }) :: any
-- Every run with something still to undo, for a plugin that is unloaded before they end.
local owing: { [Scope]: boolean } = {}
-- The runs of an agent's code that haven't ended, the newest last.
local going: { Scope } = {}

local function create(deadline: Deadline, depth: number, call: string?): Scope
	return {
		deadline = deadline,
		depth = depth,
		call = call,
		children = {},
		-- Weak, or a thread that never ends would keep itself alive through byThread.
		threads = setmetatable({}, { __mode = "k" }) :: any,
		cleanups = {},
		lingers = {},
		stopped = false,
		ended = false,
		breathedAt = os.clock(),
	}
end

function Scope.Current(): Scope?
	return byThread[coroutine.running()]
end

-- How long whatever is running here may still take.
function Scope.Deadline(): Deadline
	local current = Scope.Current()
	return if current then current.deadline else Deadline.In(nil)
end

-- So the server can tell a chain of tools from a loop.
function Scope.Depth(): number
	local current = Scope.Current()
	return if current then current.depth else 0
end

-- The server's id for the call that whatever is running here is part of. Nothing for what a person clicked.
function Scope.Asked(): string?
	local current = Scope.Current()
	return if current then current.asked else nil
end

-- The playtest that whatever is running here is about. Nothing when that is whichever is open.
function Scope.Test(): string?
	local scope = Scope.Current()
	return if scope then scope.test else nil
end

-- Another one may be open too, or come after it, so what this run asks from now on names the one it means.
function Scope.SetTest(test: string?)
	local scope = Scope.Current()
	if scope then scope.test = test end
end

-- For a call that came from outside this VM.
function Scope.Root(deadline: Deadline, depth: number, call: string?): Scope
	return create(deadline, depth, call)
end

-- Part of the run this is called from, and stopped with it.
function Scope.Inner(deadline: Deadline): Scope
	local parent = Scope.Current()
	local scope = create(deadline, if parent then parent.depth else 0, if parent then parent.call else nil)
	if parent then
		scope.parent = parent
		scope.test = parent.test
		scope.asked = parent.asked
		parent.children[scope] = true
	end
	return scope
end

function Scope.Adopt(scope: Scope)
	byThread[coroutine.running()] = scope
end

-- Calls `fn` as a part of `scope`. Raises what it raised.
function Scope.Within(scope: Scope, fn: (...any) -> ...any, ...: any)
	local thread = coroutine.running()
	local before: Scope? = byThread[thread]
	byThread[thread] = scope
	local ok: boolean, problem: any = pcall(fn, ...)
	byThread[thread] = before :: any
	if not ok then error(problem, 0) end
end

-- What this is called from is an agent's code, and it starts now.
function Scope.Begin()
	local scope = Scope.Current() :: Scope
	scope.began = os.clock()
	table.insert(going, scope)
end

-- The outermost run of an agent's code that this is part of. A handler of a signal runs on a thread that is part of
-- none, so it counts for the newest one.
function Scope.Code(): Scope?
	local found: Scope? = nil
	local scope = Scope.Current()
	while scope do
		if scope.began then found = scope end
		scope = scope.parent
	end
	return found or going[#going]
end

function Scope.Outermost(): Scope?
	local scope = Scope.Current()
	while scope and scope.parent do
		scope = scope.parent
	end
	return scope
end

-- Has whoever runs `scope` wait for `wait`, once its code is through and before anything of it is undone.
function Scope.Linger(scope: Scope, wait: (hasFailed: boolean) -> ())
	table.insert(scope.lingers, wait)
end

function Scope.Rest(scope: Scope, hasFailed: boolean)
	for _, wait in scope.lingers do
		local ok: boolean, problem: any = pcall(wait, hasFailed)
		if not ok then warn(`[Tart] {problem}`) end
	end
end

local function isGoing(scope: Scope): boolean
	for thread in scope.threads do
		if coroutine.status(thread) ~= "dead" then return true end
	end
	return false
end

local function left(scope: Scope, thread: thread, ...: any): ...any
	scope.threads[thread] = nil
	byThread[thread] = nil
	if scope.ended and scope.onIdle and not isGoing(scope) then scope.onIdle() end
	return ...
end

local function owned(fn: any): (any, Scope?)
	local scope = Scope.Current()
	if not scope or type(fn) ~= "function" then return fn, scope end
	if scope.stopped then error("this run was stopped", 0) end
	return function(...: any): ...any
		local thread = coroutine.running()
		byThread[thread] = scope
		scope.threads[thread] = true
		return left(scope, thread, fn(...))
	end, scope
end

local function keep(scope: Scope?, thread: thread): thread
	if scope and coroutine.status(thread) ~= "dead" then scope.threads[thread] = true end
	return thread
end

local Task: any = table.clone(task :: any)
function Task.spawn(target: any, ...: any): thread
	local run, scope = owned(target)
	return keep(scope, task.spawn(run, ...))
end
function Task.defer(target: any, ...: any): thread
	local run, scope = owned(target)
	return keep(scope, task.defer(run, ...))
end
function Task.delay(seconds: number?, target: any, ...: any): thread
	local run, scope = owned(target)
	return keep(scope, task.delay(seconds, run, ...))
end
Scope.Task = Task

local Coroutine: any = table.clone(coroutine :: any)
function Coroutine.create(fn: any): thread
	local run, scope = owned(fn)
	return keep(scope, coroutine.create(run))
end
function Coroutine.wrap(fn: any): (...any) -> ...any
	return coroutine.wrap((owned(fn)))
end
Scope.Coroutine = Coroutine

function Scope.Spawn(scope: Scope, fn: (...any) -> ...any, ...: any): thread
	return keep(scope, task.spawn(function(...: any)
		local thread = coroutine.running()
		byThread[thread] = scope
		scope.threads[thread] = true
		left(scope, thread, fn(...))
	end, ...))
end

-- Stops every thread of the run. Returns how many couldn't be, and are still going.
function Scope.Stop(scope: Scope): number
	scope.stopped = true
	local going: number = 0
	for child in table.clone(scope.children) do
		going += Scope.Stop(child)
	end
	for thread in table.clone(scope.threads) do
		if thread == coroutine.running() or coroutine.status(thread) == "dead" then continue end
		if not pcall(task.cancel, thread) then going += 1 end
	end
	return going
end

-- Has `item` undone when the run ends, however it ends: a function is called, a connection disconnected, a
-- thread cancelled and anything else destroyed. The last one registered goes first. Returns a function that
-- calls it off.
function Scope.Cleanup(item: any): () -> ()
	local scope = Scope.Current()
	if not scope or scope.ended then return function() end end
	local entry = { item = item }
	table.insert(scope.cleanups, entry)
	owing[scope] = true
	return function()
		local index = table.find(scope.cleanups, entry)
		if index then table.remove(scope.cleanups, index) end
		if #scope.cleanups == 0 then owing[scope] = nil end
	end
end

-- For what a tool changes in the person's Studio: `undo` runs when the returned function is called, or else when
-- the run ends or the plugin is unloaded.
function Scope.Owe(undo: () -> ...any): () -> ...any
	local callOff = Scope.Cleanup(undo)
	return function(): ...any
		callOff()
		return undo()
	end
end

-- What code sees as `tart.OnEnd`.
function Scope.OnEnd(item: any): () -> ()
	local scope = Scope.Current()
	if not scope or scope.ended then error("OnEnd is for code that is still running, and this run has ended", 2) end
	return Scope.Cleanup(item)
end

local function undo(item: any)
	local kind: string = typeof(item)
	if kind == "function" then
		item()
	elseif kind == "RBXScriptConnection" then
		item:Disconnect()
	elseif kind == "thread" then
		task.cancel(item)
	else
		item:Destroy()
	end
end

-- Ends the run: does what it registered, on time of its own since the call's may be over. Threads it left
-- behind go on, and answer to no deadline from here.
function Scope.Clean(scope: Scope)
	for child in table.clone(scope.children) do
		Scope.Clean(child)
	end
	if scope.parent then scope.parent.children[scope] = nil end
	scope.ended = true
	local index = table.find(going, scope)
	if index then table.remove(going, index) end
	if not scope.stopped then scope.deadline = Deadline.In(nil) end
	local cleanups = scope.cleanups
	scope.cleanups = {}
	owing[scope] = nil
	if #cleanups == 0 then return end

	local own = create(Deadline.In(CLEANUP_SECONDS), scope.depth)
	own.test = scope.test
	own.asked = scope.asked
	for index = #cleanups, 1, -1 do
		local finished = Deadline.Gate()
		Scope.Spawn(own, function()
			local ok: boolean, problem: any = pcall(undo, cleanups[index].item)
			if not ok then warn(`[Tart] a cleanup failed: {problem}`) end
			finished.Open()
		end)
		if not finished.Wait(own.deadline) then warn(`[Tart] a cleanup was still running {Deadline.Spent(own.deadline)} and was stopped`) end
	end
	Scope.Stop(own)
end

-- Unloading a plugin ends its threads where they are, so nothing after a wait runs any more.
function Scope.CleanAll()
	for scope in table.clone(owing) do
		task.spawn(Scope.Clean, scope)
	end
end

-- For a wait inside a tool's own code, which nothing else can end. Raises when the time is over.
function Scope.Wait(seconds: number)
	local deadline = Scope.Deadline()
	local endsAt: number = os.clock() + seconds
	while os.clock() < endsAt do
		if Deadline.Passed(deadline) then error(`stopped {Deadline.Spent(deadline)}`, 0) end
		task.wait()
	end
end

-- For long work that never waits: lets a frame through now and then, and raises once the time is over.
function Scope.Breathe()
	local scope = Scope.Current()
	if not scope or os.clock() - scope.breathedAt < WORK_SECONDS then return end
	task.wait()
	scope.breathedAt = os.clock()
	if Deadline.Passed(scope.deadline) then error(`stopped {Deadline.Spent(scope.deadline)}`, 0) end
end

return Scope
