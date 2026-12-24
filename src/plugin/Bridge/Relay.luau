--!strict

-- The edit window's half of a playtest's link: it tells the Gizmo server of each test DataModel that comes and goes, and
-- passes on what crosses the link, unread, as `peer <number> <frame>`. Transport/Link.luau is the other half.
--
-- A DataModel is told `up <greeting>` when the server can hear it and `down` when it can't. It repeats the
-- greeting before anything else, so whatever it sent to an earlier server connection is recognised and left out.
--
-- This also numbers a playtest's clients. The window outlives the server and every connection, so nobody else has to
-- remember which numbers were given.

local Links = require(script.Parent.Links)

local OPENED = "+"
local GONE = "-"
local READY = "ready"

type Peer = {
	number: number,
	link: Links.Link,
	binding: { Disconnect: (self: any) -> () }?,
	-- What it must repeat before its frames count.
	greeting: string,
	greeted: boolean,
	-- Which client it is, once it has said that it is one.
	player: number?,
}

local Relay = {}

-- In the order Studio linked them, which a reconnect doesn't change.
local peers: { Peer } = {}
local toServer: ((frame: string) -> ())? = nil
local name: string = ""
local linked: number = 0
local greetings: number = 0
-- Every number a client of the playtest these are part of has had.
local players: { number } = {}

local function tell(peer: Peer, text: string)
	-- A link can go between the check and the send, and its loss is reported on its own.
	pcall(peer.link.SendMessage, peer.link, text)
end

local function open(peer: Peer, send: (frame: string) -> ())
	greetings += 1
	peer.greeting = `up {name}:{greetings}`
	peer.greeted = false
	send(`peer {peer.number} {OPENED}`)
	tell(peer, peer.greeting)
end

-- `own` is the number it says it has, which matters when this plugin was reloaded, and `studio` the one Studio gave its player.
local function numberFor(peer: Peer, own: number, studio: number): number
	if peer.player then return peer.player end
	local function isTaken(): boolean
		for _, other in peers do
			if other.player == own then return true end
		end
		return false
	end
	local given: number = if own > 0 and not isTaken()
		then own
		elseif studio > 0 and not table.find(players, studio) then studio
		else math.max(0, table.unpack(players)) + 1
	peer.player = given
	if not table.find(players, given) then table.insert(players, given) end
	return given
end

local function heard(peer: Peer, text: any)
	local greeting: string?, own: string?, studio: string? = string.match(text, "^(up %S+) ?(%d*) ?(%d*)$")
	if greeting then
		if greeting ~= peer.greeting or not toServer then return end
		peer.greeted = true
		local player: string = if own ~= "" then ` {numberFor(peer, tonumber(own) :: number, tonumber(studio) :: number)}` else ""
		toServer(`peer {peer.number} {READY}{player}`)
	elseif peer.greeted and toServer then
		toServer(`peer {peer.number} {text}`)
	end
end

local function adopt(link: Links.Link): () -> ()
	linked += 1
	if #peers == 0 then players = {} end
	local peer: Peer = { number = linked, link = link, binding = nil, greeting = "", greeted = false, player = nil }
	table.insert(peers, peer)
	if toServer then open(peer, toServer) end
	peer.binding = link:BindToMessage(function(text: any)
		heard(peer, text)
	end)
	return function()
		table.remove(peers, table.find(peers, peer) :: number)
		if toServer then toServer(`peer {peer.number} {GONE}`) end
	end
end

-- `window` keeps this window's greetings apart from those of the plugin before a reload.
function Relay.Start(window: string)
	name = window
	Links.Each("Test", adopt)
end

-- Nothing when no playtest is linked.
function Relay.Players(): { number }?
	return if #peers > 0 then players else nil
end

-- The server can hear this window, and takes `peer` frames through `send`.
function Relay.Up(send: (frame: string) -> ())
	toServer = send
	for _, peer in peers do
		open(peer, send)
	end
end

function Relay.Down()
	if not toServer then return end
	toServer = nil
	for _, peer in peers do
		peer.greeted = false
		tell(peer, "down")
	end
end

-- Takes a frame that is for a peer, and says whether it was.
function Relay.Receive(frame: string): boolean
	if string.sub(frame, 1, 5) ~= "peer " then return false end
	local space: number? = string.find(frame, " ", 6, true)
	if not space then return true end
	local number: number? = tonumber(string.sub(frame, 6, space - 1))
	local text: string = string.sub(frame, space + 1)
	for _, peer in peers do
		if peer.number ~= number then continue end
		if text == GONE then peer.greeted = false end
		tell(peer, if text == GONE then "down" else text)
		break
	end
	return true
end

-- The plugin is going: a reloaded one can only bind these links once this one has let go.
function Relay.Stop()
	Relay.Down()
	for _, peer in peers do
		if peer.binding then peer.binding:Disconnect() end
	end
end

return Relay
