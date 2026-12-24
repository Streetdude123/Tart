--!strict

-- What the Bridge does with a message that can't cross as it is.

local serde = require("@lune/serde")
local Serialize = require("../src/plugin/Exec/Serialize")
local loadBridge = require("./loadBridge")
local loadPlugin = require("./loadPlugin")

local Deadline = loadPlugin("Exec/Deadline")

local Wire = loadPlugin("Bridge/Wire", { modules = { Serialize = Serialize } })

local MB = 1024 * 1024
-- What the server takes in one frame: maxFrameBytes in config.ts.
local FRAME_LIMIT = 8 * MB
local NEW_SERVER = { maxMessageBytes = 64 * MB, parts = true }

local Spec: { [string]: () -> () } = {}

local function joined(frames: { string }): string
	local pieces: { string } = {}
	for index, frame in frames do
		local at: string?, count: string?, piece: string? = string.match(frame, "^part %w+ (%d+) (%d+) (.*)$")
		assert(tonumber(at) == index and tonumber(count) == #frames, string.sub(frame, 1, 30))
		assert(#frame <= FRAME_LIMIT and utf8.len(frame), "a frame is too big or cuts a character")
		pieces[index] = piece :: string
	end
	return table.concat(pieces)
end

Spec["a message is cut only when one frame can't take it"] = function()
	local long: string = string.rep("a\u{3042}", 3 * MB)
	local frames: { string } = Wire.Frames(long, NEW_SERVER)
	assert(#frames == 3 and joined(frames) == long, "the pieces aren't the message")
	assert(#Wire.Frames(string.rep("a", 3 * MB), NEW_SERVER) == 1)
end

Spec["what a server sends in parts arrives whole, and one with a part missing doesn't"] = function()
	local message: string = string.rep("a\u{3042}", 3 * MB)
	local join = Wire.Joiner()
	local got: string? = nil
	local frames: { string } = Wire.Frames(message, NEW_SERVER)
	for index, frame in frames do
		got = join(frame)
		assert((got ~= nil) == (index == #frames))
	end
	assert(got == message)
	assert(join("part 7 1 3 a") == nil and join("part 7 3 3 c") == nil and join("part 7 2 3 b") == nil)
	assert(join('{"id":1}') == '{"id":1}')
end

Spec["an older server gets whole messages, or the reason there can't be one"] = function()
	assert(#Wire.Frames(string.rep("a", 7 * MB), {}) == 1)
	local frames, why = Wire.Frames(string.rep("a", 9 * MB), {})
	assert(frames == nil and string.find(why, "9 MB", 1, true), why)
end

type Session = { bridge: any, scope: any, sent: { string }, refuse: boolean, deferred: { any }, registry: any, receive: (raw: string) -> () }

local function resume(target: any, ...: any): thread
	local thread: thread = if type(target) == "function" then coroutine.create(target) else target
	local ok: boolean, problem: any = coroutine.resume(thread, ...)
	assert(ok, problem)
	return thread
end

local function runDeferred(session: Session)
	while #session.deferred > 0 do
		local call: any = table.remove(session.deferred, 1)
		resume(table.unpack(call, 1, call.n))
	end
end

-- A connected Bridge, over the real WebSocket transport and a stand-in for the engine's socket.
local function connect(server: any): Session
	local session: Session = { bridge = nil, scope = nil, sent = {}, refuse = false, deferred = {}, registry = nil, receive = nil :: any }
	local handlers: { [string]: (...any) -> () } = {}
	local socket: any = setmetatable({
		Send = function(_: any, raw: string)
			if session.refuse then error("the socket is closing") end
			table.insert(session.sent, raw)
		end,
		Close = function() end,
	}, {
		__index = function(_: any, event: string): any
			return { Connect = function(_: any, handler: (...any) -> ()) handlers[event] = handler end }
		end,
	})
	local http = {
		GenerateGUID = function(): string return "session" end,
		JSONEncode = function(_: any, value: any): string
			return serde.encode("json", value)
		end,
		JSONDecode = function(_: any, raw: string): any return serde.decode("json", raw) end,
		CreateWebStreamClient = function(): any return socket end,
	}
	local task = {
		spawn = resume,
		delay = function() end,
		defer = function(...: any) table.insert(session.deferred, table.pack(...)) end,
	}
	local registry = { definitions = {}, Collect = function() end, byName = {} }
	local dispatch = loadPlugin("Bridge/Dispatch", { modules = { Deadline = Deadline, Registry = registry }, globals = { task = task } })
	session.bridge = loadBridge({
		ContextStore = loadPlugin("Bridge/ContextStore", {}),
		Dispatch = dispatch,
		PlaceIdentity = loadPlugin("Bridge/PlaceIdentity", {}),
		Registry = registry,
		Wire = Wire,
	}, {
		task = task,
		warn = function() end,
		time = function(): number return 0 end,
	}, http).bridge
	session.bridge.Init({}, {})
	session.bridge.Connect("1", "token")
	handlers.Opened(101)
	session.receive = handlers.MessageReceived
	session.receive(serde.encode("json", { jsonrpc = "2.0", id = serde.decode("json", session.sent[1]).id, result = server }))
	runDeferred(session)
	session.registry = registry
	session.scope = loadPlugin("Exec/Scope", { globals = { task = task } })
	return session
end

local function request(session: Session, params: any): { any }
	local answer: { any } = {}
	resume(function()
		answer = { session.bridge.Request("post/process", params) }
	end)
	runDeferred(session)
	return answer
end

Spec["a big message crosses in parts, up to the size the server named"] = function()
	local session = connect({ maxMessageBytes = 7 * MB, parts = true })
	request(session, { data = string.rep("a", 6 * MB) })
	local frames: { string } = table.move(session.sent, 2, #session.sent, 1, {})
	assert(#serde.decode("json", joined(frames)).params.data == 6 * MB)

	local sentBefore: number = #session.sent
	local answer = request(session, { data = string.rep("a", 8 * MB) })
	assert(answer[1] == false and string.find(answer[2], "takes 7 MB", 1, true), tostring(answer[2]))
	assert(#session.sent == sentBefore, "part of a message that can't fit was sent")
end

Spec["a call that came in parts is run once it is whole"] = function()
	local session = connect(NEW_SERVER)
	local seen: number = 0
	session.registry.byName.big = { Run = function(arguments: any): string
		seen = #arguments.code
		return "ok"
	end }
	for _, frame in Wire.Frames(serde.encode("json", { jsonrpc = "2.0", id = "c1", method = "tool/call", params = { name = "big", arguments = { code = string.rep("a", 9 * MB) } } }), NEW_SERVER) do
		session.receive(frame)
	end
	runDeferred(session)
	assert(seen == 9 * MB, tostring(seen))
end

Spec["a request that never reaches the server fails at once and says so"] = function()
	local session = connect(NEW_SERVER)
	session.refuse = true
	local answer = request(session, {})
	assert(answer[1] == false and string.find(answer[2], "couldn't send post/process: ", 1, true), tostring(answer[2]))
end

Spec["a tool whose result can't be sent still answers, with why"] = function()
	local session = connect({ maxMessageBytes = MB, parts = true })
	session.registry.byName.big = { Run = function(): string return string.rep("a", 2 * MB) end }
	local call: string = serde.encode("json", { jsonrpc = "2.0", id = "c1", method = "tool/call", params = { name = "big" } })
	session.receive(call)
	runDeferred(session)
	local reply: any = serde.decode("json", session.sent[2])
	assert(reply.id == "c1" and reply.result.isError)
	assert(string.find(reply.result.content[1].text, "big ran, but its result couldn't be sent: it is 2.1 MB", 1, true), session.sent[2])
end

Spec["bytes that aren't UTF-8 are escaped where a message is encoded, and nothing else changes"] = function()
	local session = connect(NEW_SERVER)
	request(session, { note = "caf\u{e9}", raw = "a\255b", list = { "\254" } })
	local params: any = serde.decode("json", session.sent[2]).params
	assert(params.note == "caf\u{e9}" and params.raw == "a\\255b" and params.list[1] == "\\254", session.sent[2])
end

-- Dispatch alone, with every message that reached the connection. `held` runs what it deferred.
local function dispatcher(run: (arguments: any, call: any) -> any)
	local sent: { any } = {}
	local held: { any } = {}
	local open: boolean = true
	local dispatch = loadPlugin("Bridge/Dispatch", {
		modules = { Deadline = Deadline, Registry = { byName = { tool = { Run = run } } } },
		globals = { task = { defer = function(...: any) table.insert(held, table.pack(...)) end } },
	})
	local refusal: string? = nil
	local function send(message: any): (boolean, string?, number?)
		if refusal then
			local why = refusal
			refusal = nil
			return false, why
		end
		local size: number = #serde.encode("json", message)
		if not open then return false, "socket is closed", size end
		table.insert(sent, message)
		return true, nil, size
	end
	return {
		sent = sent,
		dispatch = dispatch,
		open = function(value: boolean) open = value end,
		refuseNext = function(why: string) refusal = why end,
		call = function(id: any, params: any?)
			local full: any = table.clone(params or {})
			full.name = "tool"
			dispatch.Handle(send, { id = id, method = "tool/call", params = full })
		end,
		cancel = function(id: any) dispatch.Handle(send, { method = "tool/cancel", params = { id = id } }) end,
		runHeld = function()
			while #held > 0 do
				resume(table.unpack(table.remove(held, 1) :: any))
			end
		end,
	}
end

Spec["ctx values cross as the game's side sends them, and one that can't says which key"] = function()
	local session = connect(NEW_SERVER)
	local odd = setmetatable({}, { __tostring = function(): string return "odd" end })
	session.bridge.CtxSet("spot", { at = 0 / 0, [2] = "two", odd = odd }, "plugin")
	runDeferred(session)
	local sent: any = serde.decode("json", session.sent[2]).params.value
	local expected: any = Serialize.ToJsonValue({ at = 0 / 0, [2] = "two", odd = odd })
	assert(serde.encode("json", sent) == serde.encode("json", expected), session.sent[2])

	local deep: any = {}
	for _ = 1, 200 do deep = { deep } end
	local ok, problem = pcall(session.bridge.CtxSet, "deep", deep, "plugin")
	assert(not ok and string.find(problem, "couldn't set ctx.deep", 1, true), problem)
end

-- What `invoke` got back, and a function that cancels the call it is part of.
local function invoking(session: Session): (any, () -> ())
	local answer: any = {}
	local deadline = Deadline.In(5)
	resume(function()
		session.scope.Adopt(session.scope.Root(deadline, 2))
		answer.ok, answer.why = session.bridge.Invoke("get_tree", {}, 60)
	end)
	runDeferred(session)
	return answer, function()
		Deadline.Cancel(deadline)
		runDeferred(session)
	end
end

Spec["a tool called by a tool gets the time that is left, and is cancelled with it"] = function()
	for _, server in { { cancelInvoke = true, parts = true }, NEW_SERVER } :: { any } do
		local session = connect(server)
		local answer, cancel = invoking(session)
		local asked: any = serde.decode("json", session.sent[2])
		assert(asked.params.depth == 2 and asked.params.remainingMs <= 5000 and asked.params.remainingMs > 4000)
		cancel()
		assert(answer.ok == false and string.find(answer.why, "cancelled", 1, true), tostring(answer.why))
		-- An older server would answer a message it doesn't know.
		assert(#session.sent == (if server.cancelInvoke then 3 else 2))
		if server.cancelInvoke then
			local told: any = serde.decode("json", session.sent[3])
			assert(told.method == "tool/cancel" and told.params.id == asked.id and told.id == nil)
		end
	end
end

Spec["an answer that can't be sent still says the libraries arrived"] = function()
	local plugin = dispatcher(function(): any
		return { content = {}, libsSynced = true }
	end)
	plugin.refuseNext("too big")
	plugin.call("a-1")
	plugin.runHeld()
	assert(plugin.sent[1].result.isError and plugin.sent[1].result.libsSynced == true)
end

Spec["a call asked for twice runs once, and the second gets the first answer"] = function()
	local runs: number = 0
	local waiting: thread? = nil
	local plugin = dispatcher(function(): string
		runs += 1
		waiting = coroutine.running()
		return coroutine.yield()
	end)
	plugin.call("a-1")
	plugin.runHeld()
	plugin.call("a-1")
	plugin.runHeld()

	-- It finishes while there's no connection, so the answer waits to be asked for.
	plugin.open(false)
	resume(waiting, "first")
	assert(#plugin.sent == 0)
	plugin.open(true)
	plugin.call("a-1", { again = true })
	plugin.runHeld()
	assert(runs == 1 and #plugin.sent == 1 and plugin.sent[1].result.content[1].text == "first")

end

Spec["a tool's job travels beside its result, and comes along when the call is asked for again"] = function()
	local plugin = dispatcher(function(): (any, any)
		return { content = {}, job = { name = "returned" } }, { name = "own" }
	end)
	for _, again in { false, true } do
		plugin.call("a-1", { again = again })
		plugin.runHeld()
		local reply: any = plugin.sent[#plugin.sent]
		assert(reply.job.name == "own" and reply.result.job.name == "returned")
	end
	assert(#plugin.sent == 2)
end

Spec["a call asked for again runs only if it never got here"] = function()
	local plugin = dispatcher(function(): string return "ran" end)
	local function answerTo(id: string, again: any): string
		plugin.call(id, { again = again })
		plugin.runHeld()
		return plugin.sent[#plugin.sent].result.content[1].text
	end
	local unsure = "may or may not have run"
	assert(string.find(answerTo("a-3", true), unsure, 1, true), "it may have been sent to another DataModel")
	assert(answerTo("a-3", "here") == "ran")
	assert(string.find(answerTo("a-2", true), unsure, 1, true))
	assert(answerTo("a-2", "here") == "ran", "a later one overtook it")
	assert(answerTo("a-4", true) == "ran")
end

Spec["it remembers a bounded number of calls, only small answers, and no older server's numbers"] = function()
	local size: number = 10
	local plugin = dispatcher(function(): string return string.rep("a", size) end)
	for index = 1, 60 do
		plugin.call(`a-{index}`)
		plugin.call(index)
		plugin.runHeld()
	end
	size = 100 * 1024
	plugin.call("a-61")
	plugin.runHeld()
	assert(#plugin.sent == 121)

	local function answerTo(id: string): string
		plugin.call(id, { again = "here" })
		plugin.runHeld()
		return plugin.sent[#plugin.sent].result.content[1].text
	end
	assert(string.find(answerTo("a-61"), "too large to keep", 1, true))
	assert(answerTo("a-12") == "aaaaaaaaaa")
	assert(string.find(answerTo("a-11"), "no longer knows", 1, true))
end

Spec["a call cancelled before it starts never runs, and one that's running is out of time"] = function()
	local deadlines: { any } = {}
	local plugin = dispatcher(function(_: any, call: any): string
		table.insert(deadlines, call.deadline)
		return coroutine.yield()
	end)
	plugin.call("a-1", { remainingMs = 5000 })
	plugin.cancel("a-1")
	plugin.runHeld()
	assert(#deadlines == 0 and string.find(plugin.sent[1].result.content[1].text, "Code did not run", 1, true))

	plugin.call("a-2", { remainingMs = 5000 })
	plugin.runHeld()
	assert(deadlines[1].limit == 5 and not Deadline.Passed(deadlines[1]))
	local before: number = #plugin.sent
	plugin.cancel("a-2")
	assert(Deadline.Passed(deadlines[1]) and Deadline.Cancelled(deadlines[1]) and #plugin.sent == before)
	plugin.cancel("a-1")
	plugin.cancel("a-9")
	assert(#plugin.sent == before + 2 and plugin.sent[before + 2].method == "tool/ended" and plugin.sent[before + 2].params.id == "a-9")

	-- An older server sends no time, which is no limit.
	plugin.call("a-3")
	plugin.runHeld()
	assert(deadlines[2].limit == math.huge)
end

return Spec
