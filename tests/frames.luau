--!strict

-- A DataModel's frames, in the order measured in Studio 0.752: what arrived (sockets, HTTP answers), then, in a
-- playtest, PreAnimation, PreSimulation and PostSimulation, then Heartbeat. In edit only Heartbeat fires.
-- - Threads deferred by what arrived wait for the frame's first signal. They run in rounds: what a round defers is the
--   next one's.
-- - Printed lines reach MessageOut after the round that printed them.
-- What nobody could tell from outside is chosen against the caller:
-- - the server's answer to an echo is already there when the next round is over
-- - `waitsLast` resumes task.wait after the Heartbeat handlers instead of before
-- task.wait never ends in the frame it began: two of them after a message took 33 ms.

export type Options = { playtest: boolean?, paused: boolean?, waitsLast: boolean?, noServer: boolean? }

local function resume(target: any, ...: any): thread
	local thread: thread = if type(target) == "function" then coroutine.create(target) else target
	local ok: boolean, problem: any = coroutine.resume(thread, ...)
	assert(ok, problem)
	return thread
end

return function(options: Options): any
	local deferred: { any } = {}
	local waiting: { thread } = {}
	local arriving: { any } = {}
	local printed: { any } = {}
	local logged: { any } = {}
	local listeners: { [string]: { [any]: () -> () } } = {}
	local world: any = { frame = 0, logged = logged }

	local echoes: { any } = {}
	local resumeAll: (threads: { any }) -> ()

	local function deliver()
		table.move(printed, 1, #printed, #logged + 1, logged)
		table.clear(printed)
		world.buffer.written = #logged
		resumeAll(echoes)
	end
	local function step(run: () -> ())
		run()
		repeat
			local round = table.clone(deferred)
			table.clear(deferred)
			for _, call in round do
				resume(table.unpack(call))
			end
			deliver()
		until #deferred == 0
	end
	function resumeAll(threads: { any })
		local due = table.clone(threads)
		table.clear(threads)
		for _, thread in due do
			resume(thread)
		end
	end
	local function fire(name: string)
		step(function()
			for connection, run in table.clone(listeners[name] or {}) do
				if listeners[name][connection] then resume(run) end
			end
		end)
	end

	world.task = {
		spawn = resume,
		defer = function(...: any): any
			table.insert(deferred, table.pack(...))
			return coroutine.create(function() end)
		end,
		wait = function()
			table.insert(waiting, coroutine.running())
			coroutine.yield()
		end,
		delay = function(): any
			return coroutine.create(function() end)
		end,
		cancel = coroutine.close,
	}
	world.runService = setmetatable({}, { __index = function(_: any, name: string): any
		return { Connect = function(_: any, run: () -> ()): any
			local connection: any = {}
			listeners[name] = listeners[name] or {}
			listeners[name][connection] = run
			function connection.Disconnect()
				listeners[name][connection] = nil
			end
			return connection
		end }
	end })
	world.buffer = {
		written = 0,
		Since = function(cursor: number): ({ any }, number)
			return table.move(logged, cursor + 1, #logged, 1, {}), 0
		end,
	}
	function world.log(severity: string, text: string)
		table.insert(printed, { severity = severity, text = text })
	end
	-- An event of the game's own, under deferred signal behaviour.
	function world.event(): any
		local handlers: { any } = {}
		return {
			Connect = function(_: any, handler: any)
				table.insert(handlers, handler)
			end,
			Fire = function(_: any, ...: any)
				for _, handler in handlers do
					world.task.defer(handler, ...)
				end
			end,
		}
	end
	-- Runs, or goes on, as an answer from outside arrives.
	function world.arrive(target: any)
		table.insert(arriving, target)
	end
	function world.http()
		world.arrive(coroutine.running())
		coroutine.yield()
	end
	world.bridge = { Request = function(): boolean
		if options.noServer then return false end
		table.insert(echoes, coroutine.running())
		coroutine.yield()
		return true
	end }
	function world.step()
		world.frame += 1
		local due = table.clone(waiting)
		table.clear(waiting)
		resumeAll(arriving)
		deliver()
		if options.playtest then
			for _, name in { "PreAnimation", "PreSimulation", "PostSimulation" } do
				if not (options.paused and name == "PreAnimation") then fire(name) end
			end
		end
		if options.waitsLast then fire("Heartbeat") end
		step(function()
			resumeAll(due)
		end)
		if not options.waitsLast then fire("Heartbeat") end
	end
	function world.connections(): number
		local count = 0
		for _, connected in listeners do
			for _ in connected do
				count += 1
			end
		end
		return count
	end
	return world
end
