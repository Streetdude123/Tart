--!strict

-- What a client gets back from Lib/Handover. The stand-in remote copies tables and passes every other value as it
-- is, as documented (https://create.roblox.com/docs/scripting/events/remote).

local loadPlugin = require("./loadPlugin")

local Spec: { [string]: () -> () } = {}

local function overTheWire(value: any): any
	if type(value) ~= "table" then return value end
	local out: { [any]: any } = {}
	for key, item in value do
		out[key] = overTheWire(item)
	end
	return out
end

-- A server and a client that see the same ReplicatedStorage.
local function sides(): (any, any, { [string]: any })
	local shared: { [string]: any } = {}
	local remote: any = setmetatable({}, {
		__newindex = function(self: any, key: string, value: any)
			rawset(self, key, value)
			if key == "Parent" then shared[self.Name] = self end
		end,
	})
	function remote.InvokeServer(_: any, ...: any): ...any
		local reply = table.pack(remote.OnServerInvoke("player", ...))
		for index = 1, reply.n do
			reply[index] = overTheWire(reply[index])
		end
		return table.unpack(reply, 1, reply.n)
	end
	local services: { [string]: any } = {
		HttpService = { GenerateGUID = function(): string return "guid" end },
		ReplicatedStorage = { WaitForChild = function(_: any, name: string): any return shared[name] end },
	}
	local function side(): any
		return loadPlugin("Lib/Handover", {
			globals = {
				game = { GetService = function(_: any, name: string): any return services[name] end },
				Instance = { new = function(): any return remote end },
			},
		})
	end
	return side(), side(), shared
end

Spec["a client gets the very values the server captured, whatever they are"] = function()
	local server, client, shared = sides()
	local instance: any = newproxy(true)
	local packet: buffer = buffer.fromstring("\0\255\1")
	local long: { number } = table.create(500, 7)
	local sent: any = table.pack(nil, packet, instance, { long = long, text = string.rep("\255", 5000), deep = { { { { { 1 } } } } } }, nil)
	local ticket: any = server.Offer(server.Keep(sent))

	local got: any = client.Take(ticket)
	assert(got.n == 5 and got[1] == nil and got[5] == nil, `{got.n} arguments`)
	assert(got[2] == packet and got[3] == instance, "a buffer or an instance was changed")
	assert(#got[4].long == 500 and #got[4].text == 5000 and got[4].deep[1][1][1][1][1] == 1, "a table was cut")
	for name in shared do
		assert(server.IsOurs({ Name = name }), `{name} would be swept up with the game's remotes`)
	end
end

Spec["what was captured doesn't change when the game edits its table"] = function()
	local server, client = sides()
	local order: any = { item = "Sword", tags = { "new" } }
	order.self = order
	local kept: any = server.Keep(table.pack(order))
	order.item, order.tags[1] = "Bow", "used"
	assert(kept[1].item == "Sword" and kept[1].tags[1] == "new" and kept[1].self == kept[1])
	assert(client.Take(server.Offer(server.Keep(table.pack("ok"))))[1] == "ok")
end

Spec["a ticket that can't be honoured says so, and a plain list needs none"] = function()
	local server, client = sides()
	local first: any = server.Offer(table.pack(1))
	for index = 1, 500 do
		server.Offer(table.pack(index))
	end
	local args, why = client.Take(first)
	assert(args == nil and string.find(why, "no longer held", 1, true), why)
	args, why = client.Take({ handover = "another server's", id = 1 })
	assert(args == nil and string.find(why, "gone", 1, true), why)
	args = client.Take({ "Sword", 3 })
	assert(args.n == 2 and args[1] == "Sword" and args[2] == 3)
end

return Spec
