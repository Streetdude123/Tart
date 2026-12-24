--!strict

-- The edit window's relay and a test DataModel's end of it, over a stand-in for PluginConnectionService.

local task = require("@lune/task")
local PluginLinks = require("./sim/PluginLinks")
local loadPlugin = require("./loadPlugin")

local Spec: { [string]: () -> () } = {}

local A_WHILE = PluginLinks.ONE_WAY * 12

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

type Peer = { received: { string }, opened: number, closed: number, connection: any, say: (text: string) -> boolean }

-- A test DataModel that says hello whenever it can be heard, as the Bridge does.
local function dial(service: any): Peer
	local peer: Peer = { received = {}, opened = 0, closed = 0, connection = nil, say = nil :: any }
	local Link = loadPlugin("Bridge/Transport/Link", { modules = { Links = linksOver(service), script = {} } })
	peer.connection = Link.Dial({ port = "1", token = "" }, {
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

Spec["a DataModel whose plugin isn't running yet still hears that the server is there"] = function()
	local edit = PluginLinks.Edit()
	local frames: { string } = {}
	local relay = relayOver(edit)
	relay.Start("window")
	relay.Up(function(frame: string) table.insert(frames, frame) end)
	local service = PluginLinks.Spawn(edit)
	task.wait(A_WHILE)
	same(frames, { "peer 1 +" })
	local peer = dial(service)
	assert(relay.Receive("peer 1 early"))
	task.wait(A_WHILE)
	same(frames, { "peer 1 +", "peer 1 hello 1" })
	same(peer.received, { "early" })
end

Spec["messages cross both ways in order, and nobody else hears them"] = function()
	local edit = PluginLinks.Edit()
	local services = { (PluginLinks.Spawn(edit)), (PluginLinks.Spawn(edit)) }
	local frames: { string } = {}
	local relay = relayOver(edit)
	relay.Start("window")
	relay.Up(function(frame: string) table.insert(frames, frame) end)
	local first, second = dial(services[1]), dial(services[2])
	task.wait(A_WHILE)
	table.clear(frames)
	local expected, sent = {}, {}
	for index = 1, 200 do
		expected[index], sent[index] = `peer 2 m{index}`, `m{index}`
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
	relay.Up(function(frame: string) table.insert(before, frame) end)
	local peer = dial(service)
	task.wait(A_WHILE)
	peer.say("late")
	relay.Down()
	relay.Up(function(frame: string) table.insert(after, frame) end)
	task.wait(A_WHILE)
	same(before, { "peer 1 +", "peer 1 hello 1" })
	same(after, { "peer 1 +", "peer 1 hello 2" })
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
	relay.Up(function(frame: string) table.insert(frames, frame) end)
	local _, third = PluginLinks.Spawn(edit)
	task.wait()
	third.lose()
	task.wait()
	same(frames, { "peer 2 +", "peer 3 +", "peer 3 -" })
	assert(relay.Receive("peer 3 too late"), "a frame for a lost DataModel is still a peer's")
end

Spec["a reloaded plugin takes over the links of the one before"] = function()
	local edit = PluginLinks.Edit()
	local service = PluginLinks.Spawn(edit)
	local old, new = relayOver(edit), relayOver(edit)
	local frames: { string } = {}
	old.Start("old")
	old.Up(function() end)
	local peer = dial(service)
	task.wait(A_WHILE)
	old.Stop()
	new.Start("new")
	new.Up(function(frame: string) table.insert(frames, frame) end)
	task.wait(A_WHILE)
	same(frames, { "peer 1 +", "peer 1 hello 2" })
	assert(peer.closed == 1)
end

Spec["a Studio from before the service is recognised without an error"] = function()
	local links = loadPlugin("Bridge/Links", {
		globals = { game = { GetService = function(): any error("not a service") end } },
	})
	assert(links.supported == false and links.CanReach("Edit") == false)
end

return Spec
