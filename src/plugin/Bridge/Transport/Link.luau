--!strict

-- A playtest DataModel's way to the server. The link to the edit window that spawned it (Bridge/Relay.luau) says when
-- the server is there, and where to open a socket that it will know for this DataModel's. Everything then goes over
-- that socket, which is quicker than through the window. Without one, it all goes over the link.
--
-- Whichever it is, it stays that until the window says otherwise or the socket drops, so messages can't overtake
-- each other. server/src/bridge/links.ts is the other half.

local Links = require(script.Parent.Parent.Links)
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
	local connection = {} :: Transport.Connection

	local function leave()
		offered = nil
		local open: Transport.Connection? = socket
		socket = nil
		if open then open.close() end
		if not carrying then return end
		carrying = nil
		handlers.closed()
	end

	local function openSocket(url: string)
		leave()
		local own: Transport.Connection? = nil
		local function instead()
			if socket ~= own then return end
			leave()
			carrying = "link"
			handlers.opened(connection)
		end
		own = WebSocket.Dial(url, {
			opened = function()
				if socket ~= own then return end
				carrying = "socket"
				handlers.opened(connection)
			end,
			received = handlers.received,
			closed = instead,
		})
		socket = own
		if not own then
			instead()
			return
		end
		task.delay(OPEN_SECONDS, function()
			if not carrying then instead() end
		end)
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
			local url: string? = string.match(text, "^socket (%S+)$")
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
			elseif text == "down" then
				leave()
			elseif carrying == "link" then
				handlers.received(text)
			end
		end)
		return leave
	end)
	return connection, nil
end

-- `whoIs` says what the window needs to number this DataModel: nothing for one that is no client, or the number it has
-- and the one Studio gave its player, each 0 when there is none.
function Link.For(whoIs: () -> string): Transport.Transport
	return {
		returns = true,
		Dial = function(_: string, handlers: Transport.Handlers): (Transport.Connection?, string?)
			return dial(whoIs, handlers)
		end,
	}
end

return Link
