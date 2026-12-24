--!strict
--!optimize 2

-- The conversation with the Gizmo server. Opens one connection, handshakes, keeps it alive, and hands
-- tool/call messages to Dispatch.
--
-- Bridge.Init(toolFolder, settings)   settings: { GetPlaceGuid: () -> string }
-- Bridge.Connect(port, token, as)     as: which playtest DataModel this is, and how it connects -- the edit session omits it
-- Bridge.Disconnect()                 deliberate; stops retrying
-- Bridge.Unload()                     disconnects and lets go of everything a reloaded plugin will want
-- Bridge.OnStatus(fn)                 fn(signal, word, line) -- drives the Panel
-- Bridge.OnUpdates(fn)               fn(state) -- what the server can update, pushed on connect
-- Bridge.CheckUpdates()              asks again; same state comes back
-- Bridge.ApplyUpdate(kind, id)       the person clicked Update; applies only the commit / sha named
-- Bridge.Invoke(name, arguments)      call another tool, in any context, through the server
-- Bridge.Test(action, params)         starts, asks about or ends this window's playtest, which the server keeps
-- Bridge.Ping()                       one empty round trip; false when it didn't complete
-- Bridge.Ctx*                         the timeline's shared context, which the server holds
-- Bridge.OnContext(fn)                fn(key, value) for each change another DataModel makes to it, nil when cleared
--
-- One Studio window runs several of these. The plugin loads into the edit DataModel and, while a
-- playtest is on, into the test server and every test client as well -- same code, different role
-- in the handshake. That is how a call for a live context reaches a real running game. How each one
-- reaches the server is Bridge/Transport's business; the edit session also relays for the others.
--
-- The reconnect rule is not the one in docs/protocol.md. That table says to skip retrying on
-- close codes 1008 and 4000, but WebStreamClient's Closed event carries no arguments at all, so
-- the plugin never sees a code. What it can see is whether the handshake ever succeeded: 1008
-- (bad token, bad version, non-JSON) always closes before the hello reply, so a close that
-- happened after the socket opened but before the reply is a configuration problem and retrying
-- it forever is pointless noise. A close with no Opened behind it is just a server that isn't
-- listening yet, which is exactly what a restart looks like, so that one keeps retrying.

local HttpService = game:GetService("HttpService")

local ContextStore = require(script.ContextStore)
local Dispatch = require(script.Dispatch)
local Deadline = require(script.Parent.Exec.Deadline)
local Links = require(script.Links)
local PlaceIdentity = require(script.PlaceIdentity)
local Registry = require(script.Registry)
local Relay = require(script.Relay)
local Scope = require(script.Parent.Exec.Scope)
local Serialize = require(script.Parent.Exec.Serialize)
local Transport = require(script.Transport)
local WebSocket = require(script.Transport.WebSocket)
local Wire = require(script.Wire)

local PROTOCOL_VERSION = 3
local BACKOFF_START = 1
local BACKOFF_MAX = 30
-- A playtest doesn't last long enough to sit out a long backoff.
local PEER_BACKOFF_MAX = 5
-- The one refusal worth retrying: the window this playtest belongs to isn't connected, or isn't clear, yet.
local NO_SESSION = -32003
-- A supersede (close 4000) also lands after a good handshake, so two Studio windows sharing a
-- sessionId would retry each other forever. Dropping out after a few near-instant closes ends
-- that without needing the close code we can't read.
local FLAP_WINDOW = 10
local FLAP_LIMIT = 4
local OLD_SERVER = "the running Gizmo server is older than this plugin; restart it"

local Bridge = {}

-- Which playtest a DataModel is in, and which window runs it.
export type Link = { linkId: string, testId: string }

-- How a playtest DataModel says which one it is and how it reaches the server.
export type Peer = {
	role: string,
	transport: Transport.Transport,
	alsoClient: boolean?,
	-- Which of the test's players this is, when Studio numbered them.
	player: (() -> number?)?,
	-- What it already knows of where it belongs, and who hears what the server settled on.
	claim: (() -> Link?)?,
	onLinked: ((link: Link) -> ())?,
}

local state = {
	transport = WebSocket :: Transport.Transport,
	connection = nil :: Transport.Connection?,
	sessionId = HttpService:GenerateGUID(false),
	port = nil :: string?,
	token = nil :: string?,
	-- The server accepted the session.
	handshakeOk = false,
	helloId = 0,
	nextId = 1,
	wantConnected = false,
	backoff = BACKOFF_START,
	connectedAt = 0,
	flaps = 0,
	role = "plugin",
	link = nil :: Link?,
	as = nil :: Peer?,
	refusals = 0,
	refusedForNow = false,
	-- On the edit session: it passes messages on for its playtests.
	relaying = false,
	-- On the edit session: the playtest it is in the middle of running.
	testId = nil :: string?,
	server = {} :: Wire.Server,
	onUpdates = nil :: ((state: any) -> ())?,
	toolFolder = nil :: Instance?,
	getPlaceGuid = nil :: (() -> string)?,
	onStatus = nil :: ((signal: string, word: string, line: string) -> ())?,
}

-- Replies we're still waiting on, keyed by the id we sent. Only Bridge.Request puts anything in
-- here; tool/call goes the other direction.
local pending: { [number]: (ok: boolean, payload: any) -> () } = {}
local handleRawMessage: (raw: string) -> ()

local function report(signal: string, word: string, line: string)
	if state.onStatus then
		state.onStatus(signal, word, line)
	end
end

local function encode(message: { [string]: any }): (boolean, string)
	local ok, encoded = pcall(HttpService.JSONEncode, HttpService, message)
	if ok and utf8.len(encoded) then
		return true, encoded
	end
	-- Only bytes that aren't UTF-8 can be helped, and looking for them is only worth it once something failed.
	return pcall(HttpService.JSONEncode, HttpService, Serialize.Encodable(message))
end

-- A silent failure means Claude waits out the whole timeout for a reply that never comes, so the
-- reason goes back to the caller, or to `lost` when the message only fails on its way.
local function send(message: { [string]: any }, lost: ((reason: string) -> ...any)?): (boolean, string?, number?)
	local ok, encoded = encode(message)
	if not ok then
		return false, encoded
	end
	local frames, problem = Wire.Frames(encoded, state.transport.kind, state.server)
	if not frames then
		return false, problem
	end
	local connection = state.connection
	if not connection then
		return false, "socket is closed", #encoded
	end
	local sent, failure = connection.send(frames, lost)
	return sent, failure, #encoded
end

-- Everything that ends with the connection, whoever ended it.
local function lose()
	state.handshakeOk = false
	Relay.Down()
	for _, waiting in table.clone(pending) do
		waiting(false, "the connection to the Gizmo server dropped")
	end
end

local function closeConnection()
	local connection = state.connection
	if not connection then
		return
	end
	-- Studio allows a few live stream clients, so the old one goes before a new one opens.
	state.connection = nil
	connection.close()
	lose()
end

local scheduleRetry: () -> ()

local function nextDelay(): number
	local delay = state.backoff
	state.backoff = math.min(delay * 2, if state.role == "plugin" then BACKOFF_MAX else PEER_BACKOFF_MAX)
	return delay
end

function handleRawMessage(raw: string)
	if Relay.Receive(raw) then
		return
	end
	local decoded, message = pcall(HttpService.JSONDecode, HttpService, raw)
	if not decoded then
		warn(`[Gizmo] server sent something that wasn't JSON: {message}`)
		return
	end

	local waiter = if message.method == nil then pending[message.id] else nil
	if waiter then
		if message.error then
			waiter(false, message.error.message)
		else
			waiter(true, message.result)
		end
		return
	end

	if message.id == state.helloId and not state.handshakeOk then
		if message.error then
			report("Fault", "refused", message.error.message)
			local forNow = state.role ~= "plugin" and message.error.code == NO_SESSION
			state.refusals += 1
			-- Coming up a moment before its window or its test server is ordinary; a second refusal isn't.
			if state.role ~= "plugin" and state.refusals == (if forNow then 2 else 1) then
				warn(`[Gizmo] this playtest isn't attached: {message.error.message}.`)
			end
			if forNow then
				state.refusedForNow = true
				return
			end
			-- Wrong token or wrong protocol version. Retrying can't fix either.
			state.wantConnected = false
			closeConnection()
			return
		end
		state.handshakeOk = true
		state.backoff = BACKOFF_START
		state.flaps = 0
		state.refusals = 0
		local result = message.result or {}
		state.server = result
		local connection = state.connection :: Transport.Connection
		connection.batch = result.batch == true
		if result.linkId and result.testId then
			state.link = { linkId = result.linkId, testId = result.testId }
			if state.as and state.as.onLinked then
				state.as.onLinked(state.link :: Link)
			end
		end
		if state.role == "plugin" and Links.supported then
			if result.relay then
				Relay.Up(function(frame: string)
					connection.send({ frame })
				end)
			else
				warn(`[Gizmo] this window's playtests can't be reached: {OLD_SERVER}.`)
			end
		end
		local count = #Registry.definitions
		-- The same four characters the server adds to tool names when two windows share a name.
		report("Live", "connected", `{count} tool{if count == 1 then "" else "s"} registered. Window {string.sub(state.sessionId, -4)}.`)
		return
	end

	-- Nothing updates on its own: the server only says what's available and waits for a click.
	if message.method == "updates/state" then
		if state.onUpdates then
			state.onUpdates(message.params)
		end
		return
	end

	if message.method == "ctx/clear" then
		ContextStore.Clear(message.params and message.params.seq)
		return
	end
	if message.method == "ctx/set" then
		ContextStore.Set(message.params.key, message.params.value, message.params.seq)
		return
	end

	Dispatch.Handle(send, message)
end

local function buildHello(): { [string]: any }?
	state.helloId = state.nextId
	state.nextId += 1
	local folder = state.toolFolder
	if not folder then
		report("Fault", "not set up", "Bridge.Init was never called with a tool folder.")
		return nil
	end
	Registry.Collect(folder)
	local as = state.as
	if as and as.transport.kind == "link" then
		-- The window has said the rest: its token, its place, and the tools, which are the same plugin's.
		return {
			jsonrpc = "2.0",
			id = state.helloId,
			method = "session/hello",
			params = {
				sessionId = state.sessionId,
				role = as.role,
				alsoClient = as.alsoClient,
				player = if as.player then as.player() else nil,
				uptime = time(),
				calls = Dispatch.Known(),
			},
		}
	end
	local placeId, placeName = PlaceIdentity.For(game.PlaceId, game.Name, state.getPlaceGuid)
	local link = state.link or (as and as.claim and as.claim())
	return {
		jsonrpc = "2.0",
		id = state.helloId,
		method = "session/hello",
		params = {
			token = state.token,
			protocolVersion = PROTOCOL_VERSION,
			sessionId = state.sessionId,
			placeId = placeId,
			placeName = placeName,
			tools = Registry.definitions,
			role = state.role,
			linkId = if link then link.linkId else nil,
			testId = if link then link.testId else state.testId,
			uptime = if as then time() else nil,
			alsoClient = as ~= nil and as.alsoClient == true,
			calls = Dispatch.Known(),
		},
	}
end

local function onClosed(reached: boolean)
	local wasLive = state.handshakeOk
	lose()
	if state.transport.returns then
		return
	end
	state.connection = nil

	if not state.wantConnected then
		report("Idle", "not connected", "Disconnected.")
		return
	end
	-- Never opened: nothing was listening. Common and temporary -- Node restarts constantly
	-- during development -- so back off and keep trying.
	if not reached or state.refusedForNow then
		scheduleRetry()
		return
	end
	if not wasLive then
		report("Fault", "refused", "Server closed before the handshake. Check the port and token.")
		state.wantConnected = false
		return
	end

	if os.clock() - state.connectedAt < FLAP_WINDOW then
		state.flaps += 1
	else
		state.flaps = 0
	end
	if state.flaps >= FLAP_LIMIT then
		report("Fault", "superseded", "Kept getting dropped -- another Studio window may hold this session.")
		state.wantConnected = false
		return
	end

	scheduleRetry()
end

local function openConnection()
	closeConnection()
	state.refusedForNow = false

	local port = state.port
	local token = state.token
	if not port or not token then
		report("Fault", "no token", "Set a port and paste the auth token first.")
		return
	end

	report("Work", "connecting", `Connecting to ws://127.0.0.1:{port}`)
	state.connectedAt = os.clock()

	local connection, problem = state.transport.Dial({ port = port, token = token }, {
		opened = function(connection: Transport.Connection)
			state.connection = connection
			local hello = buildHello()
			if hello then
				send(hello)
			end
		end,
		received = function(raw: string)
			handleRawMessage(raw)
		end,
		closed = onClosed,
	})
	if not connection then
		-- usually studio's stream client cap, which frees up as other sockets close, so keep trying
		warn(`[Gizmo] {problem}`)
		report("Fault", "failed", problem :: string)
		scheduleRetry()
		return
	end
	state.connection = connection
end

function scheduleRetry()
	local delay = nextDelay()
	report("Work", "reconnecting", `Lost the server. Retrying in {delay}s.`)

	task.delay(delay, function()
		if state.wantConnected and not state.connection then
			openConnection()
		end
	end)
end

-- Asks the server a question and waits for the answer. The server can reach the filesystem and
-- the plugin can't, which is the only reason this direction exists.
--
-- Calls `answered` once, with the reply or with why there won't be one.
local function ask(method: string, params: { [string]: any }, deadline: Deadline.Deadline, answered: (ok: boolean, payload: any) -> ())
	if not state.handshakeOk then
		answered(false, "not connected to the Gizmo server")
		return
	end

	local id = state.nextId
	state.nextId += 1
	local callOff: () -> () = function() end
	pending[id] = function(ok: boolean, payload: any)
		pending[id] = nil
		callOff()
		answered(ok, payload)
	end

	local sent, failure = send({ jsonrpc = "2.0", id = id, method = method, params = params }, function(reason)
		local waiting = pending[id]
		if waiting then
			waiting(false, `{method} didn't reach the Gizmo server: {reason}`)
		end
	end)
	if not sent then
		pending[id](false, `couldn't send {method}: {failure}`)
		return
	end

	if not pending[id] then return end
	callOff = Deadline.OnPassed(deadline, function()
		local waiting = pending[id]
		if not waiting then return end
		-- What it started has no caller any more. A server from before this can't be told.
		if method == "tool/invoke" and state.server.cancelInvoke then
			send({ jsonrpc = "2.0", method = "tool/cancel", params = { id = id } })
		end
		waiting(false, if Deadline.Cancelled(deadline)
			then `the call was cancelled while waiting for {method}`
			else `the server didn't answer {method} in time`)
	end)
end

-- Yields, so it can only be called from a tool's own thread -- Dispatch spawns one per call, so
-- blocking here holds up that call and nothing else on the socket.
local function request(method: string, params: { [string]: any }, deadline: Deadline.Deadline): (boolean, any)
	local thread = coroutine.running()
	local early: { any }? = nil
	local waiting = false
	ask(method, params, deadline, function(ok: boolean, payload: any)
		if waiting then
			-- Its run may have been stopped meanwhile.
			if coroutine.status(thread) == "suspended" then task.spawn(thread, ok, payload) end
		else
			early = { ok, payload }
		end
	end)
	if early then
		return early[1], early[2]
	end
	waiting = true
	return coroutine.yield()
end

function Bridge.Request(method: string, params: { [string]: any }, timeout: number?): (boolean, any)
	return request(method, params, Deadline.In(timeout or 15))
end

-- Only asked over a socket of its own: a link takes a frame each way, which is no quicker than waiting two.
function Bridge.Ping(): boolean
	return state.transport.kind == "websocket" and (Bridge.Request("bridge/ping", {}, 1))
end

function Bridge.Init(toolFolder: Instance, settings: { GetPlaceGuid: () -> string })
	state.toolFolder = toolFolder
	state.getPlaceGuid = settings.GetPlaceGuid
end

function Bridge.OnStatus(fn: (signal: string, word: string, line: string) -> ())
	state.onStatus = fn
end

export type UpdatesState = {
	server: { from: string, to: string, commits: number }?,
	plugin: { sha256: string, destination: string, fresh: boolean, bytes: number }?,
	running: string?, -- commit the server process started from
	head: string?, -- commit its checkout is at now
	git: boolean, -- false when the server can't use git, so it can never update itself
	gitProblem: string?, -- why, when git is false
}

function Bridge.OnUpdates(fn: (state: UpdatesState) -> ())
	state.onUpdates = fn
end

function Bridge.CheckUpdates(): (boolean, any)
	return Bridge.Request("updates/check", {}, 30)
end

function Bridge.ApplyUpdate(kind: "server" | "plugin", id: string): (boolean, string)
	local ok, payload
	if kind == "server" then
		-- git merge + npm ci on the other side; give it minutes, not seconds.
		ok, payload = Bridge.Request("server/update-apply", { commit = id }, 300)
	else
		ok, payload = Bridge.Request("plugin/update-apply", { sha256 = id }, 15)
	end
	if not ok then
		return false, tostring(payload)
	end
	return true, tostring(payload.note or payload.destination)
end

-- `as` is how a playtest DataModel says which one it is. The edit session leaves it out.
function Bridge.Connect(port: string, token: string, as: Peer?)
	state.port = port
	state.token = token
	if as then
		state.as = as
		state.role = as.role
		state.transport = as.transport
	elseif Links.supported and not state.relaying then
		state.relaying = true
		Relay.Start(state.sessionId)
	end
	state.wantConnected = true
	state.backoff = BACKOFF_START
	state.flaps = 0
	openConnection()
end

function Bridge.Disconnect()
	state.wantConnected = false
	closeConnection()
	report("Idle", "not connected", "Disconnected.")
end

function Bridge.Unload()
	Bridge.Disconnect()
	Relay.Stop()
end

function Bridge.Connection(): {
	port: string?,
	token: string?,
	sessionId: string,
	role: string,
	transport: string,
}
	return {
		port = state.port,
		token = state.token,
		sessionId = state.sessionId,
		role = state.role,
		transport = state.transport.kind,
	}
end

-- Which playtest this window is running, so a reconnect can tell the server it still is.
function Bridge.SetTest(testId: string?)
	state.testId = testId
end

-- Waits as long as the server does: it holds the playtest's deadline, and a dropped connection ends the wait.
function Bridge.Test(action: string, params: { [string]: any }?): (any?, string?)
	if state.relaying and state.handshakeOk and not state.server.relay then
		return nil, OLD_SERVER
	end
	-- Only a wait ends with the call that asked for it: a cancelled call still has to stop what it started.
	local ok, payload = request(`test/{action}`, params or {}, if action == "await" then Scope.Deadline() else Deadline.In(nil))
	if ok then
		return payload, nil
	end
	if string.find(payload, "unknown method", 1, true) then
		return nil, OLD_SERVER
	end
	return nil, payload
end

-- Calls another tool, in whatever context `arguments.context` names, through the server. This is
-- what lets a timeline event in a test client ask the edit session for a tree dump, or push work
-- onto the server and read the answer in the same snippet.
function Bridge.Invoke(name: string, arguments: { [string]: any }?, timeout: number?): (boolean, any)
	local deadline = Deadline.Within(Scope.Deadline(), timeout or 15)
	local sent = Deadline.Send(deadline)
	if not sent or sent.left <= 0 then
		return false, `{name} wasn't called: the time was over {Deadline.Spent(deadline)}`
	end
	local ok, payload = request("tool/invoke", {
		name = name,
		arguments = arguments or {},
		depth = Scope.Depth(),
		remainingMs = math.ceil(sent.left * 1000),
	}, deadline)
	if not ok then
		return false, payload
	end
	return true, payload.result
end

-- The timeline's shared context. It lives on the server because the edit DataModel, the test
-- server and each test client are separate processes -- this socket is the only thing they share.
-- Asks the Gizmo server to finish something this side can't: writing a Canvas recording out as a
-- PNG. A tool result can carry the same directive back, but a timeline event isn't a tool result.
function Bridge.Post(directive: { [string]: any }): (boolean, string)
	local ok, payload = Bridge.Request("post/process", directive, 30)
	if not ok then
		return false, tostring(payload)
	end
	return true, tostring(if type(payload) == "table" then payload.outcome else payload)
end

function Bridge.CtxSet(key: string, value: any, from: string): ()
	if not state.handshakeOk then error("timeline disconnected") end
	if type(key) ~= "string" then error("timeline keys must be strings") end

	-- Plain JSON turns a Vector3 into null without a word.
	local converts, sent = pcall(Serialize.ToJsonValue, value)
	if not converts then error(`couldn't set ctx.{key}: {sent}`, 0) end
	local settle = ContextStore.Write(key, value)
	local refused: string? = nil
	-- Nothing may yield inside a metamethod, so the write's place in the order is learned later.
	ask("ctx/set", { key = key, value = sent, from = from }, Deadline.In(15), function(ok: boolean, payload: any)
		if not ok then refused = payload end
		settle(if ok then payload.seq else nil)
	end)
	if refused then error(`couldn't set ctx.{key}: {refused}`) end
end

function Bridge.CtxRead(key: string): any
	return ContextStore.values[key]
end

-- Everything this DataModel knows of the context, its own writes included.
function Bridge.CtxValues(): { [string]: any }
	return ContextStore.values
end

function Bridge.OnContext(fn: (key: string, value: any) -> ())
	ContextStore.OnChange(fn)
end

-- Asks the server nothing: every write arrives here, and so does whatever came before this connection.
function Bridge.CtxAwait(key: string, timeout: number): any
	local value = ContextStore.values[key]
	if value ~= nil then
		return value
	end

	local thread = coroutine.running()
	local cancel: () -> ()
	local settled = false
	local function settle(result: any)
		if settled then
			return
		end
		settled = true
		cancel()
		task.spawn(thread, result)
	end
	cancel = ContextStore.OnNext(key, settle)
	task.delay(timeout, settle, nil)
	return coroutine.yield()
end

-- A notification: it reaches the server ahead of the event's own reply, so nothing has to wait for it.
function Bridge.CtxNote(text: string): boolean
	return (send({ jsonrpc = "2.0", method = "ctx/note", params = { text = text } }))
end

function Bridge.CtxClear(): boolean
	ContextStore.Clear()
	return (Bridge.Request("ctx/clear", {}, 5))
end

function Bridge.CtxSnapshot(): any
	local ok, payload = Bridge.Request("ctx/snapshot", {}, 10)
	return if ok then payload else nil
end

return Bridge
