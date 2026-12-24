--!strict

-- This DataModel's copy of the timeline context, kept current by the server's broadcasts.

local ContextStore = {
	values = {} :: { [string]: any },
	-- True once this connection has seen every write since the context was last cleared.
	complete = false,
}

local seqs: { [string]: number } = {}
local clearedAt = 0
local waiters: { [string]: { [(value: any) -> ()]: true } } = {}

-- A broadcast carries `seq`, because an HTTP peer hears the server over two requests at once and an
-- older write can land last. A local write has none and always counts.
function ContextStore.Set(key: string, value: any, seq: number?)
	if seq then
		if seq < clearedAt or seq < (seqs[key] or 0) then
			return
		end
		seqs[key] = seq
	end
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

function ContextStore.Clear(seq: number?)
	if seq then
		if seq < clearedAt then
			return
		end
		clearedAt = seq
	end
	for key in ContextStore.values do
		-- A write newer than the clear can already be here.
		if not seq or (seqs[key] or 0) < seq then
			ContextStore.values[key] = nil
		end
	end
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
