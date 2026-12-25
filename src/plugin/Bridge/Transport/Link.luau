--!strict

-- A playtest DataModel's way to the server. The link to the edit window that spawned it (Bridge/Relay.luau) says when
-- the server is there, and everything starts over that link: a DataModel that is starting up has frames of up to half a
-- second, and a socket takes three of them to open. The window also says where to open a socket that the server will
-- know for this DataModel's. Once open, it takes over, since it is quicker than through the window.
--
-- Messages can't overtake each other then: `moved` is the last each side sends over the link, and what comes over the
-- socket before it waits. If the socket drops, it says hello again over the link and stays there.
-- server/src/bridge/links.ts is the other half.

local Links = require(script.Parent.Parent.Links)
local PeerFrames = require(script.Parent.Parent.PeerFrames)
local Transport = require(script.Parent)
local WebSocket = require(script.Parent.WebSocket)

-- Studio opens one in about 16 ms, or says at once that it won't.
local OPEN_SECONDS = 3

local Link = {}

local function dial(whoIs: () -> string, handlers: Transport.Handlers): (Transport.Connection?, string?)
	local link: Links.Link? = nil
	local binding: { Disconnect: (self: any) -> () }? = nil
	local socket: Transport.Connection? = nil
	local carrying: "link" | "socket" | nil = nil
	-- The address it was given last, until it dials it or hears that the server is gone.
	local offered: string? = nil
	-- What came over the socket while the link may still have something older.
	local early: { string }? = nil
	local connection = {} :: Transport.Connection

	local function leave()
		offered = nil
		early = nil
		local open: Transport.Connection? = socket
		socket = nil
		if open then open.close() end
		if not carrying then return end
		carrying = nil
		handlers.closed()
	end

	local function begin()
		carrying = "link"
		handlers.opened(connection)
	end

	local function openSocket(url: string)
		local own: Transport.Connection? = nil
		local function stay()
			if socket ~= own or carrying ~= "link" then return end
			socket = nil
			if own then own.close() end
			if link then pcall(link.SendMessage, link, PeerFrames.STAY) end
		end
		own = WebSocket.Dial(url, {
			opened = function()
				if socket ~= own or not own or not link then return end
				if not pcall(link.SendMessage, link, PeerFrames.MOVED) then return end
				own.send({ PeerFrames.CARRY })
				carrying = "socket"
				early = {}
			end,
			received = function(raw: string)
				if early then
					table.insert(early, raw)
				else
					handlers.received(raw)
				end
			end,
			closed = function()
				if socket ~= own then return end
				if carrying == "link" then
					stay()
				else
					leave()
					begin()
				end
			end,
		})
		socket = own
		if own then
			task.delay(OPEN_SECONDS, stay)
		else
			stay()
		end
	end

	function connection.send(frames: { string }): (boolean, string?)
		local own: Transport.Connection? = socket
		if carrying == "socket" and own then
			return own.send(frames)
		end
		local open: Links.Link? = link
		if not carrying or not open then
			return false, "the Studio window this playtest belongs to isn't connected to Tart"
		end
		for _, frame in frames do
			local sent: boolean, problem: any = pcall(open.SendMessage, open, frame)
			if not sent then return false, tostring(problem) end
		end
		return true, nil
	end

	function connection.close()
		carrying = nil
		leave()
		if binding then binding:Disconnect() end
	end

	Links.Each("Edit", function(found: Links.Link): () -> ()
		link = found
		binding = found:BindToMessage(function(text: any)
			local url: string? = PeerFrames.Address(text)
			if url then
				offered = url
				-- After what else is waiting, since the server can be gone by the time this starts up. Studio takes 2 s to
				-- give up on a dead address, and a test that ends meanwhile can block HTTP for every later one.
				task.defer(function()
					if offered == url then openSocket(url) end
				end)
			elseif string.sub(text, 1, 3) == "up " then
				leave()
				found:SendMessage(text .. whoIs())
				begin()
			elseif text == "down" then
				leave()
			elseif text == PeerFrames.MOVED then
				local waiting: { string } = early or {}
				early = nil
				for _, raw in waiting do
					handlers.received(raw)
				end
			elseif carrying == "link" or early then
				handlers.received(text)
			end
		end)
		return leave
	end)
	return connection, nil
end

-- `whoIs` says what the window needs to know of this DataModel: the playtest it is part of, and for a client the number
-- it has and the one Studio gave its player, each 0 when there is none.
function Link.For(whoIs: () -> string): Transport.Transport
	return {
		returns = true,
		Dial = function(_: string, handlers: Transport.Handlers): (Transport.Connection?, string?)
			return dial(whoIs, handlers)
		end,
	}
end

return Link
