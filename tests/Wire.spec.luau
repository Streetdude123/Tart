--!strict

-- What the Bridge does with a message its transport can't carry as it is.

local serde = require("@lune/serde")
local Serialize = require("../src/plugin/Exec/Serialize")
local loadBridge = require("./loadBridge")
local loadPlugin = require("./loadPlugin")

local Wire = loadPlugin("Bridge/Wire", { modules = { Serialize = Serialize } })

-- DevForum reports of HttpService's own error: "Post data too large. Limit: 1024 KB."
local HTTP_LIMIT = 1024 * 1024
local MB = 1024 * 1024
local NEW_SERVER = { maxMessageBytes = 64 * MB, parts = true }

local Spec: { [string]: () -> () } = {}

local function joined(frames: { string }): string
	local pieces: { string } = {}
	for index, frame in frames do
		local at: string?, count: string?, piece: string? = string.match(frame, "^part %w+ (%d+) (%d+) (.*)$")
		assert(tonumber(at) == index and tonumber(count) == #frames, string.sub(frame, 1, 30))
		assert(#frame <= HTTP_LIMIT and utf8.len(frame), "a frame is too big or cuts a character")
		pieces[index] = piece :: string
	end
	return table.concat(pieces)
end

Spec["a message is cut only for a transport that can't take it whole"] = function()
	local long: string = string.rep("a\u{3042}", MB)
	assert(joined(Wire.Frames(long, "http", NEW_SERVER)) == long, "the pieces aren't the message")
	assert(#Wire.Frames(string.rep("a", 3 * MB), "websocket", NEW_SERVER) == 1)
	assert(#Wire.Frames("short", "http", NEW_SERVER) == 1)
	-- What a window relays goes on over its socket uncut, so a link's frames have to fit there too.
	for _, transport in { "websocket", "link" } do
		assert(#Wire.Frames(string.rep("a", 9 * MB), transport, NEW_SERVER) == 3, transport)
	end
end

Spec["an older server gets whole messages, or the reason there can't be one"] = function()
	assert(#Wire.Frames(string.rep("a", 7 * MB), "websocket", {}) == 1)
	for transport, size in { websocket = 9 * MB, http = 2 * MB } do
		local frames, why = Wire.Frames(string.rep("a", size), transport, {})
		assert(frames == nil and string.find(why, `{size // MB} MB`, 1, true), why)
	end
end

type Session = { bridge: any, sent: { string }, refuse: boolean, deferred: { any }, registry: any, poll: thread? }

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

-- A test server's Bridge, connected over HTTP. Like Studio, it won't post more than 1024 KB.
local function connect(server: any): Session
	local session: Session = { bridge = nil, sent = {}, refuse = false, deferred = {}, registry = nil, poll = nil }
	local http = {
		GenerateGUID = function(): string return "session" end,
		JSONEncode = function(_: any, value: any): string
			return serde.encode("json", value)
		end,
		JSONDecode = function(_: any, raw: string): any return serde.decode("json", raw) end,
		RequestAsync = function(_: any, request: any): any
			if request.Method == "GET" then
				session.poll = coroutine.running()
				return coroutine.yield()
			end
			if #request.Body > HTTP_LIMIT then error("Post data too large. Limit: 1024 KB.") end
			if session.refuse then return { StatusCode = 503, Body = "" } end
			table.insert(session.sent, request.Body)
			local messages: { string } = {}
			if #session.sent == 1 then
				messages[1] = serde.encode("json", { jsonrpc = "2.0", id = serde.decode("json", request.Body).id, result = server })
			end
			return { StatusCode = 200, Body = serde.encode("json", { messages = messages }) }
		end,
	}
	local task = {
		spawn = resume,
		delay = function() end,
		defer = function(...: any) table.insert(session.deferred, table.pack(...)) end,
	}
	local registry = { definitions = {}, Collect = function() end, byName = {} }
	local dispatch = loadPlugin("Bridge/Dispatch", { modules = { Registry = registry }, globals = { task = task } })
	local loaded = loadBridge({
		ContextStore = loadPlugin("Bridge/ContextStore", {}),
		Dispatch = dispatch,
		PlaceIdentity = loadPlugin("Bridge/PlaceIdentity", {}),
		Registry = registry,
		Wire = Wire,
	}, {
		task = task,
		warn = function() end,
		time = function(): number return 0 end,
	}, http)
	session.bridge = loaded.bridge
	session.bridge.Init({}, {})
	session.bridge.Connect("1", "token", { role = "server", transport = loaded.transports.Http })
	runDeferred(session)
	session.registry = registry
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

Spec["a big message from a test server crosses in parts, up to the size the server named"] = function()
	local session = connect({ maxMessageBytes = 3 * MB, parts = true })
	request(session, { data = string.rep("a", 2 * MB) })
	local frames: { string } = table.move(session.sent, 2, #session.sent, 1, {})
	assert(#serde.decode("json", joined(frames)).params.data == 2 * MB)

	local sentBefore: number = #session.sent
	local answer = request(session, { data = string.rep("a", 4 * MB) })
	assert(answer[1] == false and string.find(answer[2], "takes 3 MB", 1, true), tostring(answer[2]))
	assert(#session.sent == sentBefore, "part of a message that can't fit was sent")
end

Spec["a request that never reaches the server fails at once and says so"] = function()
	local session = connect(NEW_SERVER)
	session.refuse = true
	local answer = request(session, {})
	assert(answer[1] == false and string.find(answer[2], "didn't reach the Gizmo server", 1, true), tostring(answer[2]))
end

Spec["a tool whose result can't be sent still answers, with why"] = function()
	local session = connect({ maxMessageBytes = MB, parts = true })
	session.registry.byName.big = { Run = function(): string return string.rep("a", 2 * MB) end }
	local call: string = serde.encode("json", { jsonrpc = "2.0", id = "c1", method = "tool/call", params = { name = "big" } })
	resume(session.poll, { StatusCode = 200, Body = serde.encode("json", { messages = { call } }) })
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

return Spec
