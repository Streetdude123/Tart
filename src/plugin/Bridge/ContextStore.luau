--!strict

-- This DataModel's copy of the timeline context, kept current by the server's broadcasts. The server
-- numbers every write, and the higher number wins wherever two meet.

local ContextStore = {
	values = {} :: { [string]: any },
}

type Held = { value: any, seq: number }

local seqs: { [string]: number } = {}
local clearedAt = 0
local unsettled: { [string]: number } = {}
local held: { [string]: Held } = {}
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

local function accept(key: string, value: any)
	put(key, value)
	for _, listener in listeners do
		listener(key, value)
	end
end

-- What another DataModel wrote. `seq` is its place in the server's order, because an HTTP peer hears the
-- server over two requests at once and an older write can land last.
function ContextStore.Set(key: string, value: any, seq: number?)
	if not seq then
		accept(key, value)
		return
	end
	if seq < clearedAt or seq < (seqs[key] or 0) then
		return
	end
	if unsettled[key] then
		-- Which of the two is newer isn't known until the server has placed ours.
		local other = held[key]
		if not other or other.seq < seq then
			held[key] = { value = value, seq = seq }
		end
		return
	end
	seqs[key] = seq
	accept(key, value)
end

-- What this DataModel writes, which it reads back at once. Call the result with the `seq` the server gave it.
function ContextStore.Write(key: string, value: any): (seq: number?) -> ()
	unsettled[key] = (unsettled[key] or 0) + 1
	put(key, value)
	return function(seq: number?)
		if seq then
			seqs[key] = math.max(seqs[key] or 0, seq)
		end
		if unsettled[key] > 1 then
			unsettled[key] -= 1
			return
		end
		unsettled[key] = nil
		local other = held[key]
		held[key] = nil
		if other and other.seq > math.max(seqs[key] or 0, clearedAt) then
			seqs[key] = other.seq
			accept(key, other.value)
		elseif seq and seq < clearedAt then
			accept(key, nil)
		end
	end
end

function ContextStore.Clear(seq: number?)
	if seq then
		if seq < clearedAt then
			return
		end
		clearedAt = seq
	end
	for key in table.clone(ContextStore.values) do
		-- A write newer than the clear can already be here, or still be waiting for its place.
		if not seq or (not unsettled[key] and (seqs[key] or 0) < seq) then
			accept(key, nil)
		end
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
