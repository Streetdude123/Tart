--!strict

-- A test server's connection in a Studio without plugin links: long polling, which takes none of Studio's
-- few stream clients. HttpService only makes requests on a server, so test clients can't use it.

local HttpService = game:GetService("HttpService")

local Transport = require(script.Parent)

-- Keeps one request well short of any limit HttpService puts on a body.
local MAX_BATCH_BYTES = 512 * 1024

type Queued = { frame: string, lost: ((reason: string) -> ...any)? }

local Http = { kind = "http", returns = false }

function Http.Dial(address: Transport.Address, handlers: Transport.Handlers): (Transport.Connection?, string?)
	-- The server takes a hello only as a connection's first message, so each connection needs its own name.
	local key: string = HttpService:GenerateGUID(false)
	local current = true
	local reached = false
	local sending = false
	local outbox: { Queued } = {}
	local connection = { batch = false } :: Transport.Connection

	local function request(method: string, path: string, body: string?): (boolean, { StatusCode: number, Body: string }?)
		local headers: { [string]: string } = {
			["X-GIZMO-Token"] = address.token,
			["X-GIZMO-Session"] = key,
		}
		if body ~= nil then
			headers["Content-Type"] = "application/json"
		end
		local ok, response = pcall(HttpService.RequestAsync, HttpService, {
			Url = `http://localhost:{address.port}{path}`,
			Method = method,
			Headers = headers,
			Body = body,
		} :: any)
		if not ok then
			warn(`[Gizmo] HTTP {method} {path} error: {response}`)
			return false, nil
		end
		if response.StatusCode ~= 200 then
			warn(`[Gizmo] HTTP {method} {path} status {response.StatusCode}: {response.Body}`)
		end
		return response.StatusCode == 200, response
	end

	-- Returns whether the server still holds this connection open.
	local function deliver(body: string): boolean
		local ok, parsed = pcall(HttpService.JSONDecode, HttpService, body)
		if not ok or type(parsed) ~= "table" or type(parsed.messages) ~= "table" then
			return true
		end
		for _, raw in parsed.messages do
			if type(raw) == "string" and current then
				handlers.received(raw)
			end
		end
		return parsed.open ~= false
	end

	local function finish()
		if current then
			current = false
			handlers.closed(reached)
		end
	end

	local function poll()
		while current do
			local ok, response = request("GET", `/peer/poll?session={key}`)
			if not current then
				return
			end
			if not ok or not response or not deliver(response.Body) then
				finish()
			end
		end
	end

	-- One message per line: JSONEncode never writes a raw newline.
	local function takeBatch(): { Queued }
		local batch = { table.remove(outbox, 1) :: Queued }
		local size = #batch[1].frame
		while connection.batch and #outbox > 0 and size + #outbox[1].frame < MAX_BATCH_BYTES do
			local queued = table.remove(outbox, 1) :: Queued
			size += #queued.frame + 1
			table.insert(batch, queued)
		end
		return batch
	end

	local function flush()
		while current and #outbox > 0 do
			local batch = takeBatch()
			local frames: { string } = {}
			for index, queued in batch do
				frames[index] = queued.frame
			end
			local ok, response = request("POST", "/peer/send", table.concat(frames, "\n"))
			if not current then
				return
			end
			if ok and response then
				local first = not reached
				reached = true
				local open = deliver(response.Body)
				if first and open then
					task.spawn(poll)
				elseif first then
					finish()
				end
				continue
			end
			local reason = if response then `the server answered {response.StatusCode}` else "the request failed; Studio's output says why"
			for _, queued in batch do
				if queued.lost then
					-- A body HttpService refuses fails before the sender has begun to wait.
					task.defer(queued.lost, reason)
				end
			end
			if not reached then
				finish()
			end
		end
		sending = false
	end

	function connection.send(frames: { string }, lost: ((reason: string) -> ...any)?): (boolean, string?)
		for _, frame in frames do
			table.insert(outbox, { frame = frame, lost = lost })
		end
		if not sending then
			sending = true
			-- Deferred, so everything one event sends leaves in one request.
			task.defer(flush)
		end
		return true, nil
	end

	function connection.close()
		current = false
		task.spawn(request, "POST", `/peer/close?session={key}`, "")
	end

	task.defer(handlers.opened, connection)
	return connection, nil
end

return Http
