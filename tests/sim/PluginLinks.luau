--!strict

-- Stands in for PluginConnectionService between one edit window and the playtests it spawns.
--
-- From its documentation: each side sees the other as a PluginConnection with Connected, TargetId and Type;
-- Connected fires for a new one, and one made earlier has to be asked for; messages are strings or buffers and
-- arrive in order, unless the link drops first; those that come before BindToMessage are kept and delivered as it
-- is called; one callback at a time; a lost link never comes back.
-- https://create.roblox.com/docs/reference/engine/classes/PluginConnection
--
-- Measured in Studio 0.751: 16-18 ms there and back, and links lost 0.4-0.9 s after a test ends, one after another.
-- Here that is hurried, and still over before a multiplayer test started right after links anything, as in Studio.
-- A guess, the harshest one: sending on a lost link errors.

local task = require("@lune/task")

local PluginLinks = {}

PluginLinks.ONE_WAY = 0.008
PluginLinks.LOST_AFTER = { first = 0.1, last = 0.21 }

local targets = 0

local function signal(): any
	local listeners: { [any]: (...any) -> () } = {}
	return {
		Connect = function(_: any, fn: (...any) -> ()): any
			local key = {}
			listeners[key] = fn
			return { Disconnect = function() listeners[key] = nil end }
		end,
		Wait = function(self: any)
			local waiting = coroutine.running()
			local connection
			connection = self:Connect(function()
				connection.Disconnect()
				task.spawn(waiting)
			end)
			coroutine.yield()
		end,
		fire = function(...: any)
			for _, fn in table.clone(listeners) do
				task.spawn(fn, ...)
			end
		end,
	}
end

PluginLinks.signal = signal

-- One DataModel's end of a link. `frozen` holds whatever arrives, as a DataModel stopped in a debugger does, and
-- `mute` sends nothing either, as one that has ended does.
local function connectionEnd(kind: string): any
	targets += 1
	local changed = signal()
	local arrived: { any } = {}
	local callback: ((message: any) -> ())? = nil
	local own: any = { Connected = true, Type = kind, TargetId = `datamodel-{targets}`, frozen = false, mute = false, other = nil }

	local function deliver()
		while callback and not own.frozen and #arrived > 0 do
			task.spawn(callback :: any, table.remove(arrived, 1))
		end
	end
	own.deliver = deliver

	function own.BindToMessage(_: any, fn: (message: any) -> ()): any
		assert(callback == nil, "each plugin may only bind one callback at a time")
		callback = fn
		deliver()
		return { Disconnect = function() callback = nil end }
	end
	function own.SendMessage(_: any, message: any)
		assert(type(message) == "string" or type(message) == "buffer", "a message is a string or a buffer")
		assert(own.Connected, "the link is lost")
		if own.mute then return end
		local other = own.other
		table.insert(other.travelling, message)
		task.delay(PluginLinks.ONE_WAY, function()
			-- The oldest one, whichever timer this is, because timers this close can fire out of order.
			table.insert(other.arrived, table.remove(other.travelling, 1))
			other.deliver()
		end)
	end
	function own.GetPropertyChangedSignal(_: any, property: string): any
		assert(property == "Connected")
		return changed
	end
	function own.lose()
		if not own.Connected then return end
		own.Connected = false
		own.frozen = true
		changed.fire()
	end
	own.arrived, own.travelling = arrived, {}
	return own
end

local function service(reaches: string?): any
	local connected = signal()
	local open: { any } = {}
	return {
		Connected = connected,
		CanHaveConnectionType = function(_: any, kind: string): boolean return kind == reaches end,
		GetPluginConnectionsOfType = function(_: any, kind: string): { any }
			local found = {}
			for _, connection in open do
				if connection.Connected and connection.Type == kind then table.insert(found, connection) end
			end
			return found
		end,
		add = function(connection: any)
			table.insert(open, connection)
			connected.fire(connection)
		end,
	}
end

-- The edit window's service.
function PluginLinks.Edit(): any
	return service("Test")
end

-- Links a new test DataModel to the window. Returns that DataModel's service, and both ends of the link.
function PluginLinks.Spawn(edit: any): (any, { toTest: any, toEdit: any, lose: () -> () })
	local toTest, toEdit = connectionEnd("Test"), connectionEnd("Edit")
	toTest.other, toEdit.other = toEdit, toTest
	local test = service("Edit")
	test.add(toEdit)
	edit.add(toTest)
	return test, {
		toTest = toTest,
		toEdit = toEdit,
		lose = function()
			toTest.lose()
			toEdit.lose()
		end,
	}
end

return PluginLinks
