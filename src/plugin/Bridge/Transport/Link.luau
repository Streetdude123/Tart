--!strict

-- A playtest DataModel's connection, through the edit window that spawned it (Bridge/Relay.luau). Nothing is
-- dialled and nothing is retried: the window says when the server can hear this DataModel and when it can't.

local Links = require(script.Parent.Parent.Links)
local Transport = require(script.Parent)

local Link = { kind = "link", returns = true }

function Link.Dial(_: Transport.Address, handlers: Transport.Handlers): (Transport.Connection?, string?)
	local link: Links.Link? = nil
	local binding: { Disconnect: (self: any) -> () }? = nil
	local up = false
	local connection = {} :: Transport.Connection

	local function down()
		if not up then return end
		up = false
		handlers.closed(true)
	end

	function connection.send(frames: { string }): (boolean, string?)
		local open: Links.Link? = link
		if not open or not up then return false, "the Studio window this playtest belongs to isn't connected to Gizmo" end
		for _, frame in frames do
			local sent: boolean, problem: any = pcall(open.SendMessage, open, frame)
			if not sent then return false, tostring(problem) end
		end
		return true, nil
	end

	function connection.close()
		up = false
		if binding then binding:Disconnect() end
	end

	Links.Each("Edit", function(found: Links.Link): () -> ()
		link = found
		binding = found:BindToMessage(function(text: any)
			if string.sub(text, 1, 3) == "up " then
				down()
				up = true
				found:SendMessage(text)
				handlers.opened(connection)
			elseif text == "down" then
				down()
			else
				handlers.received(text)
			end
		end)
		return down
	end)
	return connection, nil
end

return Link
