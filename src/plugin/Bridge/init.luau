--!strict
--!optimize 2

-- The socket. Opens one WebStreamClient, handshakes, keeps it alive, and hands tool/call
-- messages to Dispatch.
--
-- Bridge.Init(toolFolder, settings)   settings: { GetPlaceGuid: () -> string }
-- Bridge.Connect(port, token, as)     as: { role, alsoClient, claim, onLinked } -- the edit session omits it
-- Bridge.Disconnect()                 deliberate; stops retrying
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
-- in the handshake. That is how a call for a live context reaches a real running game.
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
local PlaceIdentity = require(script.PlaceIdentity)
local Registry = require(script.Registry)
local Serialize = require(script.Parent.Exec.Serialize)
local Wire = require(script.Wire)

local PROTOCOL_VERSION = 3
local BACKOFF_START = 1
local BACKOFF_MAX = 30
-- A playtest doesn't last long enough to sit out a long backoff.
local PEER_BACKOFF_MAX = 5
-- The one refusal worth retrying: the window this playtest belongs to isn't connected, or isn't clear, yet.
local NO_SESSION = -32003
-- Keeps one request well short of any limit HttpService puts on a body.
local MAX_BATCH_BYTES = 512 * 1024
-- A supersede (close 4000) also lands after a good handshake, so two Studio windows sharing a
-- sessionId would retry each other forever. Dropping out after a few near-instant closes ends
-- that without needing the close code we can't read.
local FLAP_WINDOW = 10
local FLAP_LIMIT = 4

local Bridge = {}

-- Which playtest a DataModel is in, and which window runs it.
export type Link = { linkId: string, testId: string }

local state = {
	socket = nil :: any,
	httpMode = false,
	httpGeneration = 0,
	httpSending = false,
	-- Names one HTTP connection. The server takes a hello only as a connection's first message, so each needs its own.
	httpKey = "",
	-- An older server reads one message per request.
	canBatch = false,
	sessionId = HttpService:GenerateGUID(false),
	port = nil :: string?,
	token = nil :: string?,
	-- The reconnect decision hangs off this pair: opened means the socket reached the server at
	-- all, handshakeOk means the server accepted the session.
	opened = false,
	handshakeOk = false,
	helloId = 0,
	nextId = 1,
	wantConnected = false,
	backoff = BACKOFF_START,
	connectedAt = 0,
	flaps = 0,
	role = "plugin",
	link = nil :: Link?,
	alsoClient = false,
	claim = nil :: (() -> Link?)?,
	onLinked = nil :: ((link: Link) -> ())?,
	refusals = 0,
	refusedForNow = false,
	-- On the edit session: the playtest it is in the middle of running.
	testId = nil :: string?,
	-- Assigned by the server: 0 for a test server, 1+ for each test client.
	peerIndex = nil :: number?,
	server = {} :: Wire.Server,
	onUpdates = nil :: ((state: any) -> ())?,
	toolFolder = nil :: Instance?,
	getPlaceGuid = nil :: (() -> string)?,
	onStatus = nil :: ((signal: string, word: string, line: string) -> ())?,
}

-- Replies we're still waiting on, keyed by the id we sent. Only Bridge.Request puts anything in
-- here; tool/call goes the other direction.
local pending: { [number]: (ok: boolean, payload: any) -> () } = {}
local httpOutbox: { string } = {}
-- Who to tell when a queued frame never reaches the server; they would otherwise wait out a timeout.
local onLost: { [string]: ((reason: string) -> ())? } = {}
local handleRawMessage: (raw: string) -> ()
local flushHttpOutbox: () -> ()

local function report(signal: string, word: string, line: string)
	if state.onStatus then
		state.onStatus(signal, word, line)
	end
end

local function httpRequest(method: string, path: string, body: string?): (boolean, { StatusCode: number, Body: string }?)
	local port = state.port
	local token = state.token
	if not port or not token then
		return false, nil
	end
	local headers: { [string]: string } = {
		["X-GIZMO-Token"] = token,
		["X-GIZMO-Session"] = state.httpKey,
	}
	if body ~= nil then
		headers["Content-Type"] = "application/json"
	end
	local ok, response = pcall(HttpService.RequestAsync, HttpService, {
		Url = `http://localhost:{port}{path}`,
		Method = method,
		Headers = headers,
		Body = body,
	})
	if not ok then
		warn(`[Gizmo] HTTP {method} {path} error: {response}`)
		return false, nil
	end
	if response.StatusCode ~= 200 then
		warn(`[Gizmo] HTTP {method} {path} status {response.StatusCode}: {response.Body}`)
	end
	return true, response
end

-- Returns whether the server still holds this connection open.
local function deliverHttpPayload(responseBody: string): boolean
	local ok, parsed = pcall(HttpService.JSONDecode, HttpService, responseBody)
	if not ok or type(parsed) ~= "table" or type(parsed.messages) ~= "table" then
		return true
	end
	for _, raw in parsed.messages do
		if type(raw) == "string" then
			handleRawMessage(raw)
		end
	end
	return parsed.open ~= false
end

-- One message per line: JSONEncode never writes a raw newline.
local function takeHttpBatch(): string
	local batch = { table.remove(httpOutbox, 1) :: string }
	local size = #batch[1]
	while state.canBatch and #httpOutbox > 0 and size + #httpOutbox[1] < MAX_BATCH_BYTES do
		local encoded = table.remove(httpOutbox, 1) :: string
		size += #encoded + 1
		table.insert(batch, encoded)
	end
	return table.concat(batch, "\n")
end

local function settleFrames(body: string, lostTo: string?)
	for frame in string.gmatch(body, "[^\n]+") do
		local lost = onLost[frame]
		onLost[frame] = nil
		if lost and lostTo then
			-- A body HttpService refuses fails before the sender has begun to wait.
			task.defer(lost, lostTo)
		end
	end
end

function flushHttpOutbox()
	if state.httpSending then
		return
	end
	state.httpSending = true
	local gen = state.httpGeneration
	-- Deferred, so everything one event sends leaves in one request.
	task.defer(function()
		while state.httpMode and state.wantConnected and state.httpGeneration == gen and #httpOutbox > 0 do
			local body = takeHttpBatch()
			local ok, response = httpRequest("POST", "/peer/send", body)
			if ok and response and response.StatusCode == 200 then
				settleFrames(body)
				deliverHttpPayload(response.Body)
			else
				settleFrames(body, if response then `the server answered {response.StatusCode}` else "the request failed; Studio's output says why")
			end
		end
		if state.httpGeneration ~= gen then
			return
		end
		state.httpSending = false
		if state.httpMode and state.wantConnected and state.httpGeneration == gen and #httpOutbox > 0 then
			flushHttpOutbox()
		end
	end)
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
local function send(message: { [string]: any }, lost: ((reason: string) -> ())?): (boolean, string?)
	local ok, encoded = encode(message)
	if not ok then
		return false, encoded
	end
	local frames, problem = Wire.Frames(encoded, if state.httpMode then "http" else "websocket", state.server)
	if not frames then
		return false, problem
	end

	if state.httpMode then
		if not state.wantConnected then
			return false, "socket is closed"
		end
		for _, frame in frames do
			onLost[frame] = lost
			table.insert(httpOutbox, frame)
		end
		flushHttpOutbox()
		return true, nil
	end

	local socket = state.socket
	if not socket then
		return false, "socket is closed"
	end

	for _, frame in frames do
		local sent, failure = pcall(socket.Send, socket, frame)
		if not sent then
			return false, tostring(failure)
		end
	end
	return true, nil
end

local function closeSocket()
	if state.httpMode then
		state.httpGeneration += 1
		table.clear(httpOutbox)
		table.clear(onLost)
		state.httpSending = false
		local port = state.port
		local token = state.token
		local key = state.httpKey
		if port and token then
			task.spawn(function()
				pcall(HttpService.RequestAsync, HttpService, {
					Url = `http://localhost:{port}/peer/close?session={key}`,
					Method = "POST",
					Headers = { ["X-GIZMO-Token"] = token, ["X-GIZMO-Session"] = key },
					Body = "",
				})
			end)
		end
		return
	end
	local socket = state.socket
	if not socket then
		return
	end
	state.socket = nil
	-- Six live stream clients per session, so the old one goes before a new one opens.
	pcall(function()
		socket:Close()
	end)
end

local scheduleRetry: () -> ()

local function nextDelay(): number
	local delay = state.backoff
	state.backoff = math.min(delay * 2, if state.role == "plugin" then BACKOFF_MAX else PEER_BACKOFF_MAX)
	return delay
end

local function dropPending()
	for _, waiting in pending do
		waiting(false, "the connection to the Gizmo server dropped")
	end
end

function handleRawMessage(raw: string)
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
			closeSocket()
			return
		end
		state.handshakeOk = true
		state.backoff = BACKOFF_START
		state.flaps = 0
		state.refusals = 0
		local result = message.result or {}
		state.peerIndex = result.peerIndex
		state.canBatch = result.batch == true
		state.server = result
		if result.linkId and result.testId then
			state.link = { linkId = result.linkId, testId = result.testId }
			if state.onLinked then
				state.onLinked(state.link :: Link)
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
	local folder = state.toolFolder
	if not folder then
		report("Fault", "not set up", "Bridge.Init was never called with a tool folder.")
		return nil
	end
	Registry.Collect(folder)
	local placeId, placeName = PlaceIdentity.For(game.PlaceId, game.Name, state.getPlaceGuid)
	state.helloId = state.nextId
	state.nextId += 1
	local link = state.link or (state.claim and state.claim())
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
			uptime = if state.role == "plugin" then nil else time(),
			alsoClient = state.alsoClient,
		},
	}
end

local function openHttpPeer()
	state.httpMode = true
	state.httpGeneration += 1
	local gen = state.httpGeneration
	state.opened = false
	state.handshakeOk = false
	table.clear(httpOutbox)
	state.httpSending = false

	task.spawn(function()
		while state.wantConnected and state.httpMode and state.httpGeneration == gen do
			local hello = buildHello()
			if not hello then
				return
			end
			local okEnc, encoded = pcall(HttpService.JSONEncode, HttpService, hello)
			if not okEnc then
				return
			end
			state.httpKey = `{state.sessionId}:{state.helloId}`
			state.canBatch = false
			table.clear(httpOutbox)
			local ok, response = httpRequest("POST", "/peer/send", encoded)
			if not state.wantConnected or state.httpGeneration ~= gen then
				return
			end
			if ok and response and response.StatusCode == 200 then
				state.opened = true
				state.connectedAt = os.clock()
				deliverHttpPayload(response.Body)
				if state.handshakeOk then
					while state.wantConnected and state.httpMode and state.httpGeneration == gen and state.handshakeOk do
						local pollOk, pollRes = httpRequest("GET", `/peer/poll?session={state.httpKey}`, nil)
						if not state.wantConnected or state.httpGeneration ~= gen then
							return
						end
						if not pollOk or not pollRes or pollRes.StatusCode ~= 200 then
							break
						end
						if not deliverHttpPayload(pollRes.Body) then
							break
						end
					end
					state.handshakeOk = false
					state.opened = false
					dropPending()
				end
			end
			if not state.wantConnected or state.httpGeneration ~= gen then
				return
			end
			task.wait(nextDelay())
		end
	end)
end

local function openSocket()
	closeSocket()
	state.opened = false
	state.handshakeOk = false
	state.refusedForNow = false

	local port = state.port
	local token = state.token
	if not port or not token then
		report("Fault", "no token", "Set a port and paste the auth token first.")
		return
	end

	report("Work", "connecting", `Connecting to ws://127.0.0.1:{port}`)

	-- No Origin header: the server refuses any connection carrying one, because a webpage can
	-- reach localhost and a plugin never sends it.
	local ok, socket = pcall(function()
		return HttpService:CreateWebStreamClient(Enum.WebStreamClientType.WebSocket, {
			Url = `ws://127.0.0.1:{port}`,
		})
	end)
	if not ok then
		-- usually studio's stream client cap, which frees up as other sockets close, so keep trying
		warn(`[Gizmo] could not open a socket: {socket}`)
		report("Fault", "failed", `Could not open a socket: {socket}`)
		scheduleRetry()
		return
	end

	state.socket = socket
	state.connectedAt = os.clock()

	-- Every handler below ignores a socket that is no longer the current one. Replacing a socket
	-- fires Closed on the old one, and without this that stale event would schedule a retry
	-- alongside the connection that just replaced it.
	socket.Opened:Connect(function()
		if socket ~= state.socket then
			return
		end
		state.opened = true
		local hello = buildHello()
		if hello then
			send(hello)
		end
	end)

	socket.MessageReceived:Connect(function(raw: string)
		if socket ~= state.socket then
			return
		end
		handleRawMessage(raw)
	end)

	socket.Error:Connect(function(status: number, reason: string)
		if socket ~= state.socket then
			return
		end
		warn(`[Gizmo] socket error {status}: {reason}`)
	end)

	socket.Closed:Connect(function()
		-- No close code here -- see the note at the top of the file.
		if socket ~= state.socket then
			return
		end

		local wasOpen, wasLive = state.opened, state.handshakeOk
		state.socket = nil
		dropPending()
		state.opened = false
		state.handshakeOk = false

		if not state.wantConnected then
			report("Idle", "not connected", "Disconnected.")
			return
		end
		-- Never opened: nothing was listening. Common and temporary -- Node restarts constantly
		-- during development -- so back off and keep trying.
		if not wasOpen or state.refusedForNow then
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
	end)
end

function scheduleRetry()
	local delay = nextDelay()
	report("Work", "reconnecting", `Lost the server. Retrying in {delay}s.`)

	task.delay(delay, function()
		if state.wantConnected and not state.socket then
			openSocket()
		end
	end)
end

-- Asks the server a question and waits for the answer. The server can reach the filesystem and
-- the plugin can't, which is the only reason this direction exists.
--
-- Calls `answered` once, with the reply or with why there won't be one.
local function ask(method: string, params: { [string]: any }, timeout: number?, answered: (ok: boolean, payload: any) -> ())
	if not state.handshakeOk then
		answered(false, "not connected to the Gizmo server")
		return
	end

	local id = state.nextId
	state.nextId += 1
	pending[id] = function(ok: boolean, payload: any)
		pending[id] = nil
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

	if not timeout then
		return
	end
	task.delay(timeout, function()
		local waiting = pending[id]
		if waiting then
			waiting(false, `the server didn't answer {method} in time`)
		end
	end)
end

-- Yields, so it can only be called from a tool's own thread -- Dispatch spawns one per call, so
-- blocking here holds up that call and nothing else on the socket.
local function request(method: string, params: { [string]: any }, timeout: number?): (boolean, any)
	local thread = coroutine.running()
	local early: { any }? = nil
	local waiting = false
	ask(method, params, timeout, function(ok: boolean, payload: any)
		if waiting then
			task.spawn(thread, ok, payload)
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
	return request(method, params, timeout or 15)
end

-- Not asked over HTTP: whether that answers within a frame hasn't been measured.
function Bridge.Ping(): boolean
	return not state.httpMode and (Bridge.Request("bridge/ping", {}, 1))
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
-- `claim` gives what it already knows of where it belongs, and `onLinked` hears what the server settled on.
function Bridge.Connect(
	port: string,
	token: string,
	as: {
		role: string,
		alsoClient: boolean?,
		claim: (() -> Link?)?,
		onLinked: ((link: Link) -> ())?,
	}?
)
	state.port = port
	state.token = token
	if as then
		state.role = as.role
		state.claim = as.claim
		state.alsoClient = as.alsoClient == true
		state.onLinked = as.onLinked
	end
	state.wantConnected = true
	state.backoff = BACKOFF_START
	state.flaps = 0
	if state.role == "server" then
		-- Playtest server peers use HTTP long-polling (zero WebStreamClient slots; HttpService is server-only).
		openHttpPeer()
		return
	end
	state.httpMode = false
	openSocket()
end

function Bridge.Disconnect()
	state.wantConnected = false
	closeSocket()
	report("Idle", "not connected", "Disconnected.")
end

function Bridge.Connection(): {
	port: string?,
	token: string?,
	sessionId: string,
	role: string,
	peerIndex: number?,
	transport: "http" | "websocket",
}
	return {
		port = state.port,
		token = state.token,
		sessionId = state.sessionId,
		role = state.role,
		peerIndex = state.peerIndex,
		transport = if state.httpMode then "http" else "websocket",
	}
end

-- Which playtest this window is running, so a reconnect can tell the server it still is.
function Bridge.SetTest(testId: string?)
	state.testId = testId
end

-- Waits as long as the server does: it holds the playtest's deadline, and a dropped connection ends the wait.
function Bridge.Test(action: string, params: { [string]: any }?): (any?, string?)
	local ok, payload = request(`test/{action}`, params or {})
	if ok then
		return payload, nil
	end
	if string.find(payload, "unknown method", 1, true) then
		return nil, "the running Gizmo server is older than this plugin; restart it"
	end
	return nil, payload
end

-- Calls another tool, in whatever context `arguments.context` names, through the server. This is
-- what lets a timeline event in a test client ask the edit session for a tree dump, or push work
-- onto the server and read the answer in the same snippet.
function Bridge.Invoke(name: string, arguments: { [string]: any }?, timeout: number?): (boolean, any)
	local ok, payload = Bridge.Request("tool/invoke", {
		name = name,
		arguments = arguments or {},
		depth = Dispatch.CurrentDepth(),
	}, timeout)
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

	local settle = ContextStore.Write(key, value)
	local refused: string? = nil
	-- Nothing may yield inside a metamethod, so the write's place in the order is learned later.
	ask("ctx/set", { key = key, value = value, from = from }, 15, function(ok: boolean, payload: any)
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
