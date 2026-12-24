--!strict

-- Stands in for Bridge in the running game: the plugin holds the socket, so calls go through it.
-- The timeline context is the exception. Reading it can't yield, so the plugin keeps a copy here.

local Host: any = require(script.Parent.Exec.Host)
local Wire = require(script.Parent.Exec.Wire)

local contextValues: { [string]: any } = {}

local Bridge: { [string]: any } = {}

local writes = Wire.Queue(function(packed: string)
	Host.Ask("Bridge", "CtxSet", packed)
end)

-- Yields until every write has reached the plugin.
Bridge.Flush = writes.Drained

function Bridge.CtxRead(key: string): any
	return contextValues[key]
end

-- Queued, because this runs inside __newindex, where nothing may yield.
function Bridge.CtxSet(key: string, value: any, from: string)
	if type(key) ~= "string" then error("timeline keys must be strings", 0) end
	local encodes: boolean, packed: any = pcall(Wire.Pack, key, value, from)
	if not encodes then error(`couldn't set ctx.{key}: {packed}`, 0) end
	contextValues[key] = value
	writes.Push(packed)
end

-- What another context wrote. No key forgets everything.
function Bridge.Learn(key: string?, value: any)
	if key == nil then
		table.clear(contextValues)
	else
		contextValues[key] = value
	end
end

return setmetatable(Bridge :: any, {
	__index = function(_: any, method: string): any
		return function(...: any): ...any
			-- A question about ctx may depend on a write that is still on its way.
			Bridge.Flush()
			return Wire.Unpack(Host.Ask("Bridge", method, Wire.Pack(...)))
		end
	end,
})
