--!strict

-- Stands in for Bridge in the running game: the plugin holds the socket, so calls go through it.
-- The timeline context is the exception. Reading it can't yield, so the plugin keeps a copy here.

local Host: any = require(script.Parent.Exec.Host)
local Serialize = require(script.Parent.Exec.Serialize)
local Wire = require(script.Parent.Exec.Wire)

local contextValues: { [string]: any } = {}
-- How many of our own writes to a key haven't reached the plugin, whose copy is older until they do.
local unsent: { [string]: number } = {}

local Bridge: { [string]: any } = {}

local writes = Wire.Queue(function(packed: string)
	local key: string = Wire.Unpack(packed)
	local ok: boolean, problem: any = pcall(Host.Ask, "Bridge", "CtxSet", packed)
	local left: number = unsent[key] - 1
	unsent[key] = if left > 0 then left else nil :: any
	if ok then return end
	local isRead: boolean, held: any = pcall(Host.Ask, "Bridge", "CtxRead", Wire.Pack(key))
	if isRead and not unsent[key] then contextValues[key] = Wire.Unpack(held) end
	error(problem, 0)
end)

-- Yields until every write has reached the plugin.
Bridge.Flush = writes.Drained

function Bridge.CtxRead(key: string): any
	return contextValues[key]
end

-- Queued, because this runs inside __newindex, where nothing may yield.
function Bridge.CtxSet(key: string, value: any, from: string, was: any?)
	if type(key) ~= "string" then error("timeline keys must be strings", 0) end
	-- Converted first, since plain JSON turns a Vector3 into null without a word.
	local encodes: boolean, packed: any = pcall(function(): string
		return Wire.Pack(key, Serialize.ToJsonValue(value), from, was)
	end)
	if not encodes then error(`couldn't set ctx.{key}: {packed}`, 0) end
	contextValues[key] = value
	unsent[key] = (unsent[key] or 0) + 1
	writes.Push(packed)
end

-- Waits on this copy, so a plain read right after it can't still find the key missing.
function Bridge.CtxAwait(key: string, timeout: number): any
	local endsAt: number = os.clock() + timeout
	while contextValues[key] == nil and os.clock() < endsAt do
		task.wait()
	end
	return contextValues[key]
end

-- What another context wrote, nil when it was cleared.
function Bridge.Learn(key: string, value: any)
	if not unsent[key] then contextValues[key] = value end
end

-- Everything the plugin holds as a part starts, so nothing from an earlier timeline is left.
function Bridge.Seed(values: { [string]: any })
	for key in contextValues do
		if values[key] == nil then Bridge.Learn(key, nil) end
	end
	for key, value in values do
		Bridge.Learn(key, value)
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
