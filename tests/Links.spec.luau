--!strict

-- The edit window's relay and a test DataModel's end of it, over a stand-in for PluginConnectionService.

local serde = require("@lune/serde")
local task = require("@lune/task")
local PluginLinks = require("./sim/PluginLinks")
local loadBridge = require("./loadBridge")
local loadPlugin = require("./loadPlugin")
local PeerFrames = require("../src/plugin/Bridge/PeerFrames")

local Spec: { [string]: () -> () } = {}

local A_WHILE = 0.5
-- Link.luau waits 3 s for a socket.
local TOO_LONG = 3 + A_WHILE

local function linksOver(service: any): any
	return loadPlugin("Bridge/Links", {
		globals = {
			game = { GetService = function(): any return service end },
			Enum = { PluginConnectionTargetType = { Edit = "Edit", Test = "Test" } },
		},
	})
end

local function relayOver(service: any): any
	return loadPlugin("Bridge/Relay", { modules = { Links = linksOver(service) } })
end

local write = PeerFrames.Write

local function by(number: number, ...: string): { string }
	local frames: { string } = {}
	for _, body in { ... } do
		table.insert(frames, write(number, body))
	end
	return frames
end

-- The number of the DataModel that has just said which playtest it is part of, if that is what this frame is.
local function readied(frame: string): number?
	local number: number?, body: string = PeerFrames.Read(frame)
	return if string.sub(body, 1, #PeerFrames.READY) == PeerFrames.READY then number else nil
end

-- What the server does with a window's frames: it keeps them in `into`, and offers each DataModel a socket. One that
-- stays on its link says so, which only the server cares about.
local function hearing(relay: any, into: { string }): (frame: string) -> ()
	return function(frame: string)
		local _, body: string = PeerFrames.Read(frame)
		if body == PeerFrames.STAY then return end
		table.insert(into, frame)
		local number: number? = readied(frame)
		if number then task.delay(0, relay.Receive, write(number, `{PeerFrames.SOCKET}ws://own/{number}`)) end
	end
end

type Socket = { url: string, sent: { string }, closed: boolean, handlers: any }
type Peer = {
	received: { string },
	opened: number,
	closed: number,
	connection: any,
	say: (text: string) -> boolean,
	sockets: { Socket },
}

-- A test DataModel that says hello whenever it can be heard, as the Bridge does. Studio refuses it a socket unless
-- `sockets`, and then the spec opens and drops each one it dials.
local function dial(service: any, sockets: boolean?, who: { number }?, test: string?): Peer
	local peer: Peer = { received = {}, opened = 0, closed = 0, connection = nil, say = nil :: any, sockets = {} }
	local WebSocket = {
		Dial = function(url: string, handlers: any): (any, string?)
			if not sockets then return nil, "Too many stream clients" end
			local socket: Socket = { url = url, sent = {}, closed = false, handlers = handlers }
			table.insert(peer.sockets, socket)
			return {
				send = function(frames: { string }): boolean
					table.move(frames, 1, #frames, #socket.sent + 1, socket.sent)
					return true
				end,
				close = function() socket.closed = true end,
			}, nil
		end,
	}
	local Link = loadPlugin("Bridge/Transport/Link", {
		modules = { Links = linksOver(service), WebSocket = WebSocket, script = {} },
		globals = { task = task },
	})
	peer.connection = Link.For(function(): (string, number?, number?)
		return test or "test", if who then who[1] else nil, if who then who[2] else nil
	end).Dial("", {
		opened = function(connection: any)
			peer.opened += 1
			connection.send({ `hello {peer.opened}` })
		end,
		received = function(raw: string) table.insert(peer.received, raw) end,
		closed = function() peer.closed += 1 end,
	})
	peer.say = function(text: string): boolean
		return (peer.connection.send({ text }))
	end
	return peer
end

local function same(got: { string }, expected: { string })
	local a, b = table.concat(got, "|"), table.concat(expected, "|")
	assert(a == b, `got {string.sub(a, 1, 200)}, expected {string.sub(b, 1, 200)}`)
end

local function ready(number: number, test: string, player: number?): string
	return write(number, PeerFrames.Ready(test, player))
end

-- Who has become ready since it was last asked, and as which client.
local function saidReady(frames: { string }, expected: { string })
	task.wait(A_WHILE)
	local got: { string } = {}
	for _, frame in frames do
		if readied(frame) then table.insert(got, frame) end
	end
	table.sort(got)
	table.sort(expected)
	same(got, expected)
	table.clear(frames)
end

Spec["a DataModel says hello over its link and goes on over a socket of its own, and nothing overtakes"] = function()
	local edit = PluginLinks.Edit()
	local service, link = PluginLinks.Spawn(edit)
	local frames: { string } = {}
	local relay = relayOver(edit)
	relay.Start("window")
	relay.Up(hearing(relay, frames))
	local peer = dial(service, true)
	task.wait(A_WHILE)
	assert(#peer.sockets == 1 and peer.sockets[1].url == "ws://own/1")
	same(frames, by(1, PeerFrames.OPENED, PeerFrames.Ready("test"), "hello 1"))
	peer.sockets[1].handlers.opened()
	assert(peer.say("m1"))
	peer.sockets[1].handlers.received("m3")
	relay.Receive(write(1, "m2"))
	task.wait(A_WHILE)
	same(peer.received, { "m2" })
	relay.Receive(write(1, PeerFrames.MOVED))
	task.wait(A_WHILE)
	peer.sockets[1].handlers.received("m4")
	same(peer.received, { "m2", "m3", "m4" })
	same(peer.sockets[1].sent, { PeerFrames.CARRY, "m1" })
	same(frames, by(1, PeerFrames.OPENED, PeerFrames.Ready("test"), "hello 1", PeerFrames.MOVED))
	assert(peer.opened == 1 and peer.closed == 0, "the move looked like a new connection")

	relay.Down()
	task.wait(A_WHILE)
	assert(peer.sockets[1].closed and peer.closed == 1, "it kept its socket without a window")
	relay.Up(hearing(relay, frames))
	task.wait(A_WHILE)
	assert(#peer.sockets == 2, "it wasn't offered another")
	relay.Down()
	task.wait(TOO_LONG)
	assert(peer.sockets[2].closed and peer.opened == 2 and peer.closed == 2, "it kept a socket that was still opening")
	relay.Up(hearing(relay, frames))
	task.wait(A_WHILE)
	peer.sockets[3].handlers.opened()
	link.lose()
	task.wait()
	assert(peer.sockets[3].closed and peer.closed == 3, "it outlived its link")
end

Spec["a DataModel whose window has no server opens no socket, not even at an address from before"] = function()
	local edit = PluginLinks.Edit()
	local service = PluginLinks.Spawn(edit)
	local relay = relayOver(edit)
	relay.Start("window")
	local alone = dial(service, true)
	task.wait(TOO_LONG)
	assert(#alone.sockets == 0, "it dialled a server nobody told it of")

	local later = PluginLinks.Edit()
	local starting = PluginLinks.Spawn(later)
	relay = relayOver(later)
	relay.Start("window")
	relay.Up(function(frame: string)
		-- As the server does, before the plugin in there has said anything.
		if frame == write(1, PeerFrames.OPENED) then relay.Receive(write(1, `{PeerFrames.SOCKET}ws://own/1`)) end
	end)
	relay.Down()
	-- Both are waiting for it by the time it starts.
	task.wait(A_WHILE)
	local late = dial(starting, true)
	task.wait(TOO_LONG)
	assert(#late.sockets == 0, "it dialled a server that was gone before it started")
end

Spec["a socket that drops or never opens leaves the link, and no other is tried"] = function()
	for _, opens in { true, false } do
		local edit = PluginLinks.Edit()
		local service = PluginLinks.Spawn(edit)
		local frames: { string } = {}
		local relay = relayOver(edit)
		relay.Start("window")
		relay.Up(hearing(relay, frames))
		local peer = dial(service, true)
		task.wait(A_WHILE)
		local socket = peer.sockets[1]
		if opens then
			socket.handlers.opened()
			socket.handlers.closed()
		end
		task.wait(TOO_LONG)
		assert(peer.say("m1"))
		-- One that opens after all is too late.
		socket.handlers.opened()
		task.wait(A_WHILE)
		local before: { string } = by(1, PeerFrames.OPENED, PeerFrames.Ready("test"), "hello 1")
		local moved: { string } = if opens then by(1, PeerFrames.MOVED, "hello 2", "m1") else by(1, "m1")
		same(frames, table.move(moved, 1, #moved, #before + 1, before))
		assert(socket.closed and #peer.sockets == 1 and peer.closed == (if opens then 1 else 0))
	end
end

Spec["a DataModel whose plugin isn't running yet still hears that the server is there"] = function()
	local edit = PluginLinks.Edit()
	local frames: { string } = {}
	local relay = relayOver(edit)
	relay.Start("window")
	relay.Up(hearing(relay, frames))
	local service = PluginLinks.Spawn(edit)
	task.wait(A_WHILE)
	same(frames, by(1, PeerFrames.OPENED))
	dial(service)
	task.wait(A_WHILE)
	same(frames, by(1, PeerFrames.OPENED, PeerFrames.Ready("test"), "hello 1"))
end

Spec["messages cross both ways in order, and nobody else hears them"] = function()
	local edit = PluginLinks.Edit()
	local services = { (PluginLinks.Spawn(edit)), (PluginLinks.Spawn(edit)) }
	local frames: { string } = {}
	local relay = relayOver(edit)
	relay.Start("window")
	relay.Up(hearing(relay, frames))
	local first, second = dial(services[1]), dial(services[2])
	task.wait(A_WHILE)
	table.clear(frames)
	local expected, sent = {}, {}
	for index = 1, 200 do
		expected[index], sent[index] = write(2, `m{index}`), `m{index}`
		second.say(sent[index])
		relay.Receive(expected[index])
	end
	assert(relay.Receive('{"jsonrpc":"2.0"}') == false, "the window's own message was taken for a peer's")
	task.wait(A_WHILE)
	same(frames, expected)
	same(second.received, sent)
	same(first.received, {})
end

Spec["what a DataModel sent to an earlier server connection never reaches the next one"] = function()
	local edit = PluginLinks.Edit()
	local service = PluginLinks.Spawn(edit)
	local relay = relayOver(edit)
	local before: { string }, after: { string } = {}, {}
	relay.Start("window")
	relay.Up(hearing(relay, before))
	local peer = dial(service)
	task.wait(A_WHILE)
	peer.say("late")
	relay.Down()
	relay.Up(hearing(relay, after))
	task.wait(A_WHILE)
	same(before, by(1, PeerFrames.OPENED, PeerFrames.Ready("test"), "hello 1"))
	same(after, by(1, PeerFrames.OPENED, PeerFrames.Ready("test"), "hello 2"))
	assert(peer.closed == 1 and peer.opened == 2)
	relay.Down()
	task.wait(A_WHILE)
	assert(peer.say("nobody there") == false, "a message with nowhere to go was accepted")
end

Spec["a lost DataModel is reported once, and the others keep their numbers"] = function()
	local edit = PluginLinks.Edit()
	local _, first = PluginLinks.Spawn(edit)
	PluginLinks.Spawn(edit)
	local frames: { string } = {}
	local relay = relayOver(edit)
	relay.Start("window")
	first.lose()
	task.wait()
	relay.Up(hearing(relay, frames))
	local _, third = PluginLinks.Spawn(edit)
	task.wait()
	third.lose()
	task.wait()
	same(frames, { write(2, PeerFrames.OPENED), write(3, PeerFrames.OPENED), write(3, PeerFrames.GONE) })
	assert(relay.Receive(write(3, "too late")), "a frame for a lost DataModel is still a peer's")
end

Spec["the window numbers clients as Studio does, and no number goes to a second one, whatever connection or plugin it is"] = function()
	local edit = PluginLinks.Edit()
	local frames: { string } = {}
	local relay = relayOver(edit)
	relay.Start("window")
	relay.Up(hearing(relay, frames))
	local function join(who: { number }?): (any, any)
		local service, link = PluginLinks.Spawn(edit)
		dial(service, false, who)
		task.wait(A_WHILE)
		return service, link
	end
	join(nil)
	local _, second = join({ 0, 2 })
	join({ 0, 1 })
	saidReady(frames, { ready(1, "test"), ready(2, "test", 2), ready(3, "test", 1) })
	second.lose()
	join({ 0, 2 })
	saidReady(frames, { ready(4, "test", 3) })
	relay.Down()
	join({ 0, 0 })
	relay.Up(hearing(relay, frames))
	saidReady(frames, { ready(1, "test"), ready(3, "test", 1), ready(4, "test", 3), ready(5, "test", 4) })
	same({ table.concat(relay.Players().test, ",") }, { "2,1,3,4" })

	-- The window's plugin is reloaded, and only the DataModels still know.
	relay.Stop()
	edit = PluginLinks.Edit()
	relay = relayOver(edit)
	relay.Start("reloaded")
	relay.Up(hearing(relay, frames))
	join({ 3, 2 })
	join({ 0, 3 })
	join({ 3, 0 })
	saidReady(frames, { ready(1, "test", 3), ready(2, "test", 4), ready(3, "test", 5) })
end

Spec["each playtest numbers its clients from 1, whatever others are linked"] = function()
	local edit = PluginLinks.Edit()
	local frames: { string } = {}
	local relay = relayOver(edit)
	relay.Start("window")
	relay.Up(hearing(relay, frames))
	local function join(who: { number }?, test: string): any
		local service, link = PluginLinks.Spawn(edit)
		dial(service, false, who, test)
		return link
	end
	local first = { join(nil, "old"), join({ 0, 1 }, "old") }
	-- Studio had linked this one before the test that is mixed in here.
	local late = PluginLinks.Spawn(edit)
	join({ 0, 1 }, "new")
	join(nil, "new")
	saidReady(frames, { ready(1, "old"), ready(2, "old", 1), ready(4, "new", 1), ready(5, "new") })
	dial(late, false, { 0, 1 }, "old")
	join({ 0, 0 }, "new")
	saidReady(frames, { ready(3, "old", 2), ready(6, "new", 2) })
	local used = relay.Players()
	same({ table.concat(used.old, ","), table.concat(used.new, ",") }, { "1,2", "1,2" })
	for _, link in first do link.lose() end
	assert(relay.Players().old, "it forgot a test that still has a client")
end

Spec["a reloaded plugin takes over the links of the one before"] = function()
	local edit = PluginLinks.Edit()
	local service = PluginLinks.Spawn(edit)
	local old, new = relayOver(edit), relayOver(edit)
	local frames: { string } = {}
	old.Start("old")
	old.Up(hearing(old, {}))
	local peer = dial(service)
	task.wait(A_WHILE)
	old.Stop()
	new.Start("new")
	new.Up(hearing(new, frames))
	task.wait(A_WHILE)
	same(frames, by(1, PeerFrames.OPENED, PeerFrames.Ready("test"), "hello 2"))
	assert(peer.closed == 1)
end

Spec["a Studio from before the service is recognised without an error"] = function()
	local links = loadPlugin("Bridge/Links", {
		globals = { game = { GetService = function(): any error("not a service") end } },
	})
	assert(links.supported == false and links.CanReach("Edit") == false)
end

-- What a window waits before each new try when the server accepts it and drops it, over and over.
-- With `refused`, the server closes before it answers the hello.
-- With `outdated`, it says this plugin is of another version, takes one update and restarts.
local function waits(times: number, refused: boolean?, outdated: boolean?): { number }
	local waited: { number } = {}
	local retry: (() -> ())? = nil
	local handlers: any = nil
	local connection = {
		send = function(frames: { string }): boolean
			if refused then return true end
			local hello: any = serde.decode("json", frames[1])
			if outdated and hello.method == "session/hello" then
				handlers.received(serde.encode("json", { jsonrpc = "2.0", id = hello.id, error = { code = -32004, message = "another version" } }))
				return true
			end
			handlers.received(serde.encode("json", { jsonrpc = "2.0", id = hello.id, result = { ok = true } }))
			return true
		end,
		close = function() end,
	}
	local bridge = loadBridge({
		ContextStore = {},
		Dispatch = {},
		PlaceIdentity = { For = function(): (string, string) return "1", "Place" end },
		Registry = { definitions = {}, Collect = function() end },
		WebSocket = {
			returns = false,
			Dial = function(_: string, given: any): any
				handlers = given
				return connection
			end,
		},
	}, {
		task = {
			delay = function(wait: number, again: () -> ())
				table.insert(waited, wait)
				retry = again
			end,
		},
	}, {
		GenerateGUID = function(): string return "session" end,
		JSONEncode = function(_: any, value: any): string return serde.encode("json", value) end,
		JSONDecode = function(_: any, raw: string): any return serde.decode("json", raw) end,
	}).bridge
	bridge.Init({}, {})
	bridge.Connect("1", "token")
	for _ = 1, times do
		handlers.opened(connection)
		if outdated then
			assert(bridge.CheckUpdates(), "it can't ask for updates")
			assert(not bridge.Request("tool/invoke", {}), "it was let in")
		end
		retry = nil
		handlers.closed()
		assert(retry, "it gave up")
		local again = retry :: () -> ()
		again()
	end
	return waited
end

Spec["a window never stops dialling: every 3 s at most, and from 1 s again after a server that took it"] = function()
	same(waits(5) :: any, { 1, 1, 1, 1, 1 } :: any)
	same(waits(5, true) :: any, { 1, 2, 3, 3, 3 } :: any)
	same(waits(3, false, true) :: any, { 1, 2, 3 } :: any)
end

return Spec
