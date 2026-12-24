--!strict

-- The edit window's connection, and the socket a playtest DataModel opens beside its link.

local HttpService = game:GetService("HttpService")

local Transport = require(script.Parent)

local WebSocket = { returns = false }

function WebSocket.Dial(url: string, handlers: Transport.Handlers): (Transport.Connection?, string?)
	-- No Origin header: the server refuses any connection carrying one, because a webpage can
	-- reach localhost and a plugin never sends it.
	local ok, socket = pcall(function()
		return HttpService:CreateWebStreamClient(Enum.WebStreamClientType.WebSocket, { Url = url })
	end)
	if not ok then
		return nil, `Could not open a socket: {socket}`
	end

	-- Closing a socket fires Closed on it, which must not count against the one that replaces it.
	local current = true
	local isOpen = false
	local connection = {} :: Transport.Connection

	function connection.send(frames: { string }): (boolean, string?)
		for _, frame in frames do
			local sent, failure = pcall(socket.Send, socket, frame)
			if not sent then
				return false, tostring(failure)
			end
		end
		return true, nil
	end

	function connection.close()
		current = false
		pcall(function()
			socket:Close()
		end)
	end

	socket.Opened:Connect(function()
		if current then
			isOpen = true
			handlers.opened(connection)
		end
	end)
	socket.MessageReceived:Connect(function(raw: string)
		if current then
			handlers.received(raw)
		end
	end)
	socket.Error:Connect(function(status: number, reason: string)
		-- One that never opened is a server that isn't running, which the panel shows and every retry would repeat.
		if current and isOpen then
			warn(`[Gizmo] socket error {status}: {reason}`)
		end
	end)
	-- No close code here -- see the note at the top of Bridge.
	socket.Closed:Connect(function()
		if current then
			current = false
			handlers.closed()
		end
	end)
	return connection, nil
end

return WebSocket
