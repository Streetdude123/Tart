--!strict
--!optimize 2

-- The conversation with the Tart server. Opens one connection, handshakes, keeps it alive, and hands
-- tool/call messages to Dispatch.
--
-- Bridge.Init(toolFolder, settings)   settings: { GetPlaceGuid: () -> string }
-- Bridge.Connect(port, token)         the edit window's connection
-- Bridge.Join(as)                     a playtest DataModel's, through the window that spawned it
-- Bridge.Disconnect()                 deliberate; stops retrying
-- Bridge.Unload()                     disconnects and lets go of everything a reloaded plugin will want
-- Bridge.OnStatus(fn)                 fn(signal, word, line, isTrying) -- drives the Panel
-- Bridge.OnUpdates(fn)               fn(state) -- what the server can update, pushed on connect
-- Bridge.CheckUpdates()              asks again; same state comes back
-- Bridge.ApplyUpdate(kind, id)       the person clicked Update; applies only the commit / sha named
-- Bridge.Invoke(name, arguments)      call another tool, in any context, through the server
-- Bridge.Test(action, params)         starts, asks about or ends this window's playtest, which the server keeps
-- Bridge.ReportErrors(report)         tells the server what a playtest's scripts threw
-- Bridge.Ctx*                         the timeline's shared context, which the server holds
-- Bridge.OnContext(fn)                fn(key, value) for each change another DataModel makes to it, nil when cleared
--
-- One Studio window runs several of these. The plugin loads into the edit DataModel and, while a
-- playtest is on, into the test server and every test client as well -- same code, different role
-- in the handshake. That is how a call for a live context reaches a real running game. How each one
-- reaches the server is Bridge/Transport's business; the edit session also relays for the others.
--
-- WebStreamClient's Closed event carries no close code, so the plugin can't tell why a socket closed. It doesn't have
-- to: the server refuses a hello with a reply, and only that stops it. Anything else is a server that is restarting or
-- isn't there yet, so it dials again for as long as the person hasn't disconnected.

local HttpService = game:GetService("HttpService")

local ContextStore = require(script.ContextStore)
local Dispatch = require(script.Dispatch)
local Deadline = require(script.Parent.Exec.Deadline)
local encode = require(script.Parent.Exec.Json)
local Links = require(script.Links)
local PlaceIdentity = require(script.PlaceIdentity)
local Registry = require(script.Registry)
local Relay = require(script.Relay)
local Scope = require(script.Parent.Exec.Scope)
local Serialize = require(script.Parent.Exec.Serialize)
local Transport = require(script.Transport)
local WebSocket = require(script.Transport.WebSocket)
local Wire = require(script.Wire)

-- The same as in the server's protocol.ts.
local PROTOCOL_VERSION = 6
local WRONG_VERSION = -32004
local BACKOFF_START = 1
-- A server that isn't there costs a try next to nothing, and an agent is waiting for the window to come back.
local BACKOFF_MAX = 3
-- What they started or wait for has no use once the call that asked is over.
local ENDS_WITH_CALL: { [string]: boolean } = { ["tool/invoke"] = true, ["test/ready"] = true, ["test/start"] = true, ["test/refresh"] = true }

local Bridge = {}

-- How a playtest DataModel says which one it is and how it reaches the server.
export type Peer = {
	role: string,
	transport: Transport.Transport,
	alsoClient: boolean?,
	-- Told which client of the playtest this is.
	numbered: ((given: number?) -> ())?,
}

local state = {
	transport = WebSocket :: Transport.Transport,
	connection = nil :: Transport.Connection?,
	sessionId = HttpService:GenerateGUID(false),
	url = "",
	token = nil :: string?,
	-- What the server made of the hello. One of another version only takes updates, and refuses the rest itself.
	taken = nil :: "session" | "updates" | nil,
	helloId = 0,
	nextId = 1,
	wantConnected = false,
	backoff = BACKOFF_START,
	role = "plugin",
	as = nil :: Peer?,
	-- On the edit session: it passes messages on for its playtests.
	relaying = false,
	-- On the edit session: the playtest it is in the middle of running.
	testId = nil :: string?,
	server = {} :: Wire.Server,
	join = Wire.Joiner(),
	onUpdates = nil :: ((state: any) -> ())?,
	toolFolder = nil :: Instance?,
	getPlaceGuid = nil :: (() -> string)?,
	onStatus = nil :: ((signal: string, word: string, line: string, isTrying: boolean) -> ())?,
}

-- Replies we're still waiting on, keyed by the id we sent. Only Bridge.Request puts anything in
-- here; tool/call goes the other direction.
local pending: { [number]: (ok: boolean, payload: any) -> () } = {}
local handleRawMessage: (raw: string) -> ()

local function report(signal: string, word: string, line: string)
	if state.onStatus then
		state.onStatus(signal, word, line, state.wantConnected)
	end
end

-- A silent failure means Claude waits out the whole timeout for a reply that never comes, so the
-- reason goes back to the caller.
local function send(message: { [string]: any }): (boolean, string?, number?)
	local ok, encoded = pcall(encode, message)
	if not ok then
		return false, encoded
	end
	local frames, problem = Wire.Frames(encoded, state.server)
	if not frames then
		return false, problem
	end
	local connection = state.connection
	if not connection then
		return false, "socket is closed", #encoded
	end
	local sent, failure = connection.send(frames)
	return sent, failure, #encoded
end

-- Everything that ends with the connection, whoever ended it.
local function lose()
	state.taken = nil
	Relay.Down()
	for _, waiting in table.clone(pending) do
		waiting(false, "the connection to the Tart server dropped")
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
	state.backoff = math.min(delay * 2, BACKOFF_MAX)
	return delay
end

function handleRawMessage(raw: string)
	if Relay.Receive(raw) then
		return
	end
	local whole = state.join(raw)
	if not whole then return end
	local decoded, message = pcall(HttpService.JSONDecode, HttpService, whole)
	if not decoded then
		warn(`[Tart] server sent something that wasn't JSON: {message}`)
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

	if message.id == state.helloId and not state.taken then
		if message.error then
			-- An update of either side ends this one, and the server restarts itself after its own.
			local isOutdated = message.error.code == WRONG_VERSION
			-- Otherwise it's a wrong token or tool list. Retrying can't fix either.
			state.wantConnected = isOutdated
			report("Fault", "refused", message.error.message)
			if state.as then
				warn(`[Tart] this playtest isn't attached: {message.error.message}.`)
			end
			if isOutdated then state.taken = "updates" else closeConnection() end
			return
		end
		state.taken = "session"
		local result = message.result or {}
		state.server = result
		if state.as and state.as.numbered then state.as.numbered(result.player) end
		local connection = state.connection :: Transport.Connection
		if not state.as and Links.supported then
			Relay.Up(function(frame: string)
				connection.send({ frame })
			end)
			send({ jsonrpc = "2.0", method = "test/linked" })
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
		ContextStore.Clear(message.params.seq)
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
	if as then
		-- The window has said the rest: its token, its place, and the tools, which are the same plugin's.
		return {
			jsonrpc = "2.0",
			id = state.helloId,
			method = "session/hello",
			params = {
				sessionId = state.sessionId,
				role = as.role,
				alsoClient = as.alsoClient,
				uptime = time(),
			},
		}
	end
	local placeId, placeName = PlaceIdentity.For(game.PlaceId, game.Name, state.getPlaceGuid)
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
			testId = state.testId,
			players = Relay.Players(),
		},
	}
end

local function onClosed()
	local wasLive = state.taken == "session"
	lose()
	if state.transport.returns then
		return
	end
	state.connection = nil

	if not state.wantConnected then
		report("Idle", "not connected", "Disconnected.")
		return
	end
	if wasLive then state.backoff = BACKOFF_START end
	scheduleRetry()
end

local function openConnection()
	closeConnection()

	report("Work", "connecting", `Connecting to {state.url}`)

	local connection, problem = state.transport.Dial(state.url, {
		opened = function(connection: Transport.Connection)
			state.connection = connection
			state.join = Wire.Joiner()
			local hello = buildHello()
			if hello then
				send(hello)
			end
		end,
		received = handleRawMessage,
		closed = onClosed,
	})
	if not connection then
		-- usually studio's stream client cap, which frees up as other sockets close, so keep trying
		warn(`[Tart] {problem}`)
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
	if not state.taken then
		answered(false, "not connected to the Tart server")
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

	local sent, failure = send({ jsonrpc = "2.0", id = id, method = method, params = params, call = Scope.Asked() })
	if not sent then
		pending[id](false, `couldn't send {method}: {failure}`)
		return
	end

	if not pending[id] then return end
	callOff = Deadline.OnPassed(deadline, function()
		local waiting = pending[id]
		if not waiting then return end
		if ENDS_WITH_CALL[method] then
			send({ jsonrpc = "2.0", method = "tool/cancel", params = { id = id } })
		end
		-- It may have been given its turn already, which others wait for, and only the answer says so.
		if method == "test/start" then return end
		waiting(false, if Deadline.Cancelled(deadline)
			then `the call was cancelled while waiting for {method}`
			else `the server didn't answer {method} in time`)
	end)
end

-- Yields, so it can only be called from a tool's own thread -- Dispatch spawns one per call, so
-- blocking here holds up that call and nothing else on the socket.
local function request(method: string, params: { [string]: any }, deadline: Deadline.Deadline): (boolean, any)
	local answered = Deadline.Gate()
	local ok: boolean, answer: any = false, nil
	ask(method, params, deadline, function(...: any)
		ok, answer = ...
		answered.Open()
	end)
	-- `ask` keeps to the deadline and always answers.
	answered.Wait(Deadline.In(nil))
	return ok, answer
end

function Bridge.Request(method: string, params: { [string]: any }, timeout: number?): (boolean, any)
	return request(method, params, Deadline.In(timeout or 15))
end

function Bridge.Init(toolFolder: Instance, settings: { GetPlaceGuid: () -> string })
	state.toolFolder = toolFolder
	state.getPlaceGuid = settings.GetPlaceGuid
end

-- `isTrying` until somebody disconnects or trying can't help, whatever the signal says meanwhile.
function Bridge.OnStatus(fn: (signal: string, word: string, line: string, isTrying: boolean) -> ())
	state.onStatus = fn
end

export type UpdatesState = {
	server: { from: string, to: string, commits: number }?,
	plugin: { sha256: string, destination: string, fresh: boolean, bytes: number }?,
	rojo: { sha256: string, destination: string }?, -- what Tart needs in Rojo's plugin to connect it, unless it's in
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

function Bridge.ApplyUpdate(kind: "server" | "plugin" | "rojo", id: string): (boolean, string)
	local ok, payload
	if kind == "server" then
		-- npm ci on the other side; give it minutes, not seconds.
		ok, payload = Bridge.Request("server/update-apply", { commit = id }, 300)
	else
		ok, payload = Bridge.Request(`{kind}/update-apply`, { sha256 = id }, 15)
	end
	if not ok then
		return false, tostring(payload)
	end
	return true, tostring(payload.note or payload.destination)
end

local function start()
	state.wantConnected = true
	state.backoff = BACKOFF_START
	openConnection()
end

function Bridge.Connect(port: string, token: string)
	state.url = `ws://127.0.0.1:{port}`
	state.token = token
	if Links.supported and not state.relaying then
		state.relaying = true
		Relay.Start(state.sessionId)
	end
	start()
end

function Bridge.Join(as: Peer)
	state.as = as
	state.role = as.role
	state.transport = as.transport
	start()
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
	sessionId: string,
	role: string,
	player: number?,
}
	return {
		sessionId = state.sessionId,
		role = state.role,
		player = state.server and state.server.player,
	}
end

-- Which playtest this window is running, so a reconnect can tell the server it still is.
function Bridge.SetTest(testId: string?)
	state.testId = testId
end

-- Waits as long as the server does: it holds the playtest's deadline, and a dropped connection ends the wait.
function Bridge.Test(action: string, params: { [string]: any }?): (any?, string?)
	if not Links.supported then
		return nil, Links.OLD_STUDIO
	end
	local sent: { [string]: any } = table.clone(params or {})
	sent.test = Scope.Test()
	local left = Deadline.Send(Scope.Deadline())
	local isLimited = ENDS_WITH_CALL[`test/{action}`]
	if isLimited and left then sent.remainingMs = math.ceil(left.left * 1000) end
	-- Only waits end with the call that asked for them: a cancelled call still has to stop what it started.
	local ok, payload = request(`test/{action}`, sent, if action == "await" or isLimited then Scope.Deadline() else Deadline.In(nil))
	if not ok then return nil, payload end
	return payload, nil
end

-- Calls another tool, in whatever context `arguments.context` names, through the server. This is
-- what lets a timeline event in a test client ask the edit session for a tree dump, or push work
-- onto the server and read the answer in the same snippet.
-- `fromGame` when code in the running game's VM asked, which the server lets do less.
function Bridge.Invoke(name: string, arguments: { [string]: any }?, timeout: number?, fromGame: boolean?): (boolean, any)
	local deadline = Deadline.Within(Scope.Deadline(), timeout or 15)
	local sent = Deadline.Send(deadline)
	if not sent or sent.left <= 0 then
		return false, `{name} wasn't called: the time was over {Deadline.Spent(deadline)}`
	end
	local ok, payload = request("tool/invoke", {
		name = name,
		arguments = arguments or {},
		depth = Scope.Depth(),
		test = Scope.Test(),
		remainingMs = math.ceil(sent.left * 1000),
		fromGame = fromGame,
	}, deadline)
	if not ok then
		return false, payload
	end
	-- The tool restarted the playtest this run was about.
	if payload.result.test then Scope.SetTest(payload.result.test) end
	return true, payload.result
end

-- Asks the Tart server to finish something this side can't, like writing a Canvas recording out as a PNG.
function Bridge.Post(directive: { [string]: any }): (boolean, string)
	local ok, payload = Bridge.Request("post/process", directive, 30)
	if not ok then
		return false, tostring(payload)
	end
	return true, tostring(if type(payload) == "table" then payload.outcome else payload)
end

-- The timeline's shared context lives on the server because the edit DataModel, the test server and each test client
-- are separate processes.
-- `was` when `value` is a table changed in place: what it was as plain data when this DataModel last had it from the
-- server or sent it. The server then puts it together with what others changed in it since.
function Bridge.CtxSet(key: string, value: any, from: string, was: any?): ()
	if state.taken ~= "session" then error("timeline disconnected") end
	if type(key) ~= "string" then error("timeline keys must be strings") end

	-- Plain JSON turns a Vector3 into null without a word.
	local converts, sent = pcall(Serialize.ToJsonValue, value)
	if not converts then error(`couldn't set ctx.{key}: {sent}`, 0) end
	local settle = ContextStore.Write(key, value)
	local refused: string? = nil
	local isWriting: boolean = true
	-- Nothing may yield inside a metamethod, so the write's place in the order is learned later.
	ask("ctx/set", { key = key, value = sent, from = from, was = was }, Deadline.In(15), function(ok: boolean, payload: any)
		settle(if ok then payload.seq else nil)
		if ok then return end
		refused = `couldn't set ctx.{key}: {payload}`
		-- The code that wrote it has gone on, and a timeline reports what the log says.
		if not isWriting then warn(`[Tart] {refused}. It is back to what it was`) end
	end)
	isWriting = false
	if refused then error(refused, 0) end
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

	local arrived = Deadline.Gate()
	local callOff = ContextStore.OnNext(key, function(written: any)
		value = written
		arrived.Open()
	end)
	arrived.Wait(Deadline.In(timeout))
	callOff()
	return value
end

-- Says that the call this is part of is still at work, which starts its timeout over, and those of the calls it is part of.
function Bridge.Tell(progress: number, what: string)
	send({ jsonrpc = "2.0", method = "tool/progress", params = { id = Scope.Asked(), progress = progress, message = what } })
end

-- A notification: it reaches the server ahead of the event's own reply, so nothing has to wait for it.
function Bridge.CtxNote(text: string): boolean
	return (send({ jsonrpc = "2.0", method = "ctx/note", params = { text = text } }))
end

-- A notification too, so a call that ends the playtest right after can't overtake it.
function Bridge.ReportErrors(report: any): boolean
	return state.taken == "session" and (send({ jsonrpc = "2.0", method = "test/errors", params = report }))
end

-- Yields until `of` contexts have come to this point, and returns whether they did in time.
function Bridge.CtxMeet(who: string, of: number, seconds: number): boolean
	return (request("ctx/meet", { who = who, of = of }, Deadline.Within(Scope.Deadline(), seconds)))
end

-- The server tells every DataModel, this one included, before it answers.
function Bridge.CtxClear(): boolean
	return (Bridge.Request("ctx/clear", {}, 5))
end

function Bridge.CtxSnapshot(): any
	local ok, payload = Bridge.Request("ctx/snapshot", {}, 10)
	return if ok then payload else nil
end

return Bridge
