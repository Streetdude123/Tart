--!strict

-- How the plugin's VM and the game's call each other. A BindableFunction mangles mixed and sparse
-- tables, so arguments and results that may hold them cross as JSON, with nils kept in their places.

local HttpService = game:GetService("HttpService")

local encode = require(script.Parent.Json)

local Wire = {}

function Wire.Pack(...: any): string
	local count: number = select("#", ...)
	local values: { [string]: any } = {}
	for index = 1, count do
		values[tostring(index)] = (select(index, ...))
	end
	return encode({ count = count, values = values })
end

function Wire.Unpack(packed: string): ...any
	local message: any = HttpService:JSONDecode(packed)
	local values: { any } = {}
	for index = 1, message.count do
		values[index] = message.values[tostring(index)]
	end
	return table.unpack(values, 1, message.count)
end

-- An OnInvoke whose errors reach the caller as errors, whatever the engine does with them.
function Wire.Answer(handle: (...any) -> ...any): (...any) -> ...any
	return function(...: any): ...any
		return pcall(handle, ...)
	end
end

local function settle(ok: boolean, ...: any): ...any
	if not ok then error((...), 0) end
	return ...
end

function Wire.Ask(bindable: BindableFunction, ...: any): ...any
	return settle(bindable:Invoke(...))
end

-- Sends one item at a time, in order, without making the caller wait. `Drained` yields until none are left.
function Wire.Queue(send: (item: string) -> ()): { Push: (item: string) -> (), Drained: () -> () }
	local waiting: { string } = {}
	local sending = false

	local function drain()
		while #waiting > 0 do
			local ok: boolean, problem: any = pcall(send, table.remove(waiting, 1) :: string)
			if not ok then warn(`[Tart] a timeline ctx write was lost: {problem}`) end
		end
		sending = false
	end

	return {
		Push = function(item: string)
			table.insert(waiting, item)
			if sending then return end
			sending = true
			task.spawn(drain)
		end,
		Drained = function()
			while sending do
				task.wait()
			end
		end,
	}
end

return Wire
