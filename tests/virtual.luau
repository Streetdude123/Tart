--!strict

-- Loads the specs, and whatever they load, on a clock that jumps to the next thing due, so a wait takes no time and
-- a slow machine can't change the order. They still ask for `@lune/task` and `os.clock`, and get the ones here.

local fs = require("@lune/fs")
local luau = require("@lune/luau")

local Virtual = {}

local FRAME: number = 1 / 60
-- What reading the clock or resuming a thread takes, so that a loop waiting for either to add up ends.
local TICK: number = 1e-5

type Call = { thread: thread, arguments: { [any]: any } }
type Timer = Call & { at: number }
type Outside = { thread: thread, call: (path: string) -> any, path: string }

local now: number = 0
local timers: { Timer } = {}
local deferred: { Call } = {}
local outside: { Outside } = {}

local function resume(thread: thread, arguments: { [any]: any })
	if coroutine.status(thread) ~= "suspended" then return end
	now += TICK
	local ok: boolean, problem: any = coroutine.resume(thread, table.unpack(arguments, 1, arguments.n))
	if not ok then print(`{problem}\n{debug.traceback(thread)}`) end
end

local function threadOf(target: any): thread
	return if type(target) == "thread" then target else coroutine.create(target)
end

local function at(seconds: number, thread: thread, arguments: { [any]: any })
	local timer: Timer = { at = now + math.max(seconds, FRAME), thread = thread, arguments = arguments }
	local index: number = #timers + 1
	while index > 1 and timers[index - 1].at > timer.at do
		index -= 1
	end
	table.insert(timers, index, timer)
end

local task = {
	spawn = function(target: any, ...: any): thread
		local thread: thread = threadOf(target)
		resume(thread, table.pack(...))
		return thread
	end,
	defer = function(target: any, ...: any): thread
		local thread: thread = threadOf(target)
		table.insert(deferred, { thread = thread, arguments = table.pack(...) })
		return thread
	end,
	delay = function(seconds: number?, target: any, ...: any): thread
		local thread: thread = threadOf(target)
		at(seconds or 0, thread, table.pack(...))
		return thread
	end,
	wait = function(seconds: number?): number
		local startedAt: number = now
		at(seconds or 0, coroutine.running(), {})
		coroutine.yield()
		return now - startedAt
	end,
	cancel = function(thread: thread)
		coroutine.close(thread)
	end,
}

local startedAt: number = os.time()
local clockwork: { [string]: any } = table.clone(os) :: any
function clockwork.clock(): number
	now += TICK
	return now
end
function clockwork.time(date: any): number
	return if date then os.time(date) else startedAt + math.floor(now)
end

-- Lune's file calls yield to Lune, which can't resume a thread of ours, so `Virtual.Run` makes them.
local isRunning: boolean = false
local function kept(call: (path: string) -> any): (path: string) -> any
	local known: { [string]: any } = {}
	return function(path: string): any
		if known[path] == nil then
			if isRunning then
				table.insert(outside, { thread = coroutine.running(), call = call, path = path })
				known[path] = coroutine.yield()
			else
				known[path] = call(path)
			end
		end
		return known[path]
	end
end

local files: { [string]: any } = table.clone(fs) :: any
for _, name in { "readFile", "readDir", "isDir", "isFile" } do
	files[name] = kept((fs :: any)[name])
end

local compiled: { [string]: string } = {}
local function loadLuau(source: string, options: any): any
	if options and options.environment then options.environment.os = options.environment.os or clockwork end
	if not compiled[source] then
		local ok: boolean, bytecode: any = pcall(luau.compile, source)
		-- Loading the source itself words the error.
		if not ok then return luau.load(source, options) end
		compiled[source] = bytecode
	end
	return luau.load(compiled[source], options)
end

local loaded: { [string]: any } = {
	["@lune/task"] = task,
	["@lune/fs"] = files,
	["@lune/luau"] = { compile = luau.compile, load = loadLuau },
}

local function resolve(folder: string, target: string): string
	local parts: { string } = string.split(folder, "/")
	for _, part in string.split(target, "/") do
		if part == ".." then
			table.remove(parts)
		elseif part ~= "." and part ~= "@self" then
			table.insert(parts, part)
		end
	end
	return table.concat(parts, "/")
end

local function load(path: string, folder: string): any
	if loaded[path] == nil then
		-- Locals rather than an environment, which would make Luau run the whole file three times slower.
		local source: string = `local require, os = ... {files.readFile(`{path}.luau`)}`
		loaded[path] = luau.load(source, { debugName = path, codegenEnabled = string.sub(path, 1, 4) == "src/" } :: any)(function(target: string): any
			if string.sub(target, 1, 5) == "@lune" then return loaded[target] or (require :: any)(target) end
			local wanted: string = resolve(folder, target)
			if files.isDir(wanted) then return load(`{wanted}/init`, wanted) end
			return load(wanted, string.match(wanted, "^(.*)/") :: string)
		end, clockwork)
	end
	return loaded[path]
end

-- `path` is from the repository's root, without its extension.
function Virtual.Load(path: string): any
	return load(path, string.match(path, "^(.*)/") :: string)
end

-- Runs `case` until it returns, or `seconds` have passed for it. What it left running is dropped with it.
function Virtual.Run(case: () -> (), seconds: number): (boolean, any)
	local ok: boolean, problem: any = false, nil
	local isDone: boolean = false
	local endsAt: number = now + seconds
	table.clear(timers)
	table.clear(deferred)
	table.clear(outside)
	isRunning = true
	task.spawn(function()
		ok, problem = pcall(case)
		isDone = true
	end)
	while not isDone and now < endsAt do
		local asked: Outside? = table.remove(outside)
		local call: Call? = if not asked then table.remove(deferred, 1) else nil
		if asked then
			resume(asked.thread, table.pack(asked.call(asked.path)))
		elseif call then
			resume(call.thread, call.arguments)
		elseif timers[1] then
			local timer: Timer = table.remove(timers, 1) :: Timer
			now = math.max(now, timer.at)
			resume(timer.thread, timer.arguments)
		else
			problem = "it waits for something that never comes"
			break
		end
	end
	isRunning = false
	if not isDone then problem = problem or `still running after {seconds}s` end
	return ok, problem
end

return Virtual
