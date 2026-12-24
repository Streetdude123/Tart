--!strict

-- This DataModel's copy of the timeline context, kept current by the server's broadcasts. The server
-- numbers every write, and the higher number wins wherever two meet.

local ContextStore = {
	values = {} :: { [string]: any },
}

type Write = { value: any, seq: number }

-- The newest write to each key that the server has placed, which is what the key holds for everyone.
local placed: { [string]: Write } = {}
-- The write `values` shows, which runs ahead of `placed` while one from here waits for its place.
local shown: { [string]: Write } = {}
local unsettled: { [string]: number } = {}
local clearedAt = 0
local waiters: { [string]: { [(value: any) -> ()]: true } } = {}
local listeners: { (key: string, value: any) -> () } = {}

local function put(key: string, value: any)
	ContextStore.values[key] = value

	local waiting = waiters[key]
	if value == nil or not waiting then
		return
	end
	waiters[key] = nil
	for wake in waiting do
		wake(value)
	end
end

local function place(key: string, write: Write)
	local newest = placed[key]
	if write.seq >= clearedAt and (not newest or write.seq >= newest.seq) then placed[key] = write end
end

-- Shows what the server has, unless a write from here may turn out to be newer.
local function catchUp(key: string)
	local newest = placed[key]
	if unsettled[key] or shown[key] == newest then return end
	shown[key] = newest
	local value: any = if newest then newest.value else nil
	put(key, value)
	for _, listener in listeners do
		listener(key, value)
	end
end

-- What another DataModel wrote. `seq` is its place in the server's order, which is how a reconnect's history and this
-- DataModel's own writes are told from newer ones.
function ContextStore.Set(key: string, value: any, seq: number)
	place(key, { value = value, seq = seq })
	catchUp(key)
end

-- What this DataModel writes, which it reads back at once. Call the result with the `seq` the server gave it, or
-- without one if it was refused.
function ContextStore.Write(key: string, value: any): (seq: number?) -> ()
	local write: Write = { value = value, seq = 0 }
	unsettled[key] = (unsettled[key] or 0) + 1
	shown[key] = write
	put(key, value)
	return function(seq: number?)
		if seq then
			write.seq = seq
			place(key, write)
		end
		unsettled[key] = if unsettled[key] > 1 then unsettled[key] - 1 else nil :: any
		catchUp(key)
	end
end

function ContextStore.Clear(seq: number)
	if seq < clearedAt then return end
	clearedAt = seq
	for key, write in table.clone(placed) do
		-- A write newer than the clear can already be here.
		if write.seq >= seq then continue end
		placed[key] = nil
		catchUp(key)
	end
end

function ContextStore.OnChange(listener: (key: string, value: any) -> ())
	table.insert(listeners, listener)
end

-- Calls `wake` once, with the next value `key` takes. Returns a function that calls it off.
function ContextStore.OnNext(key: string, wake: (value: any) -> ()): () -> ()
	local waiting = waiters[key] or {}
	waiters[key] = waiting
	waiting[wake] = true
	return function()
		waiting[wake] = nil
	end
end

return ContextStore
