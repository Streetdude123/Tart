--!strict

-- The tables that code got from the timeline's ctx or put there, to notice what it changes in them in place: Luau tells
-- nobody of `table.insert(ctx.log, x)`.

local Serialize = require(script.Parent.Parent.Exec.Serialize)

-- By each key that it is under, what the others have of it.
type Held = { [string]: any }
type Send = (key: string, value: any, was: any?) -> ()

export type Tables = {
	Hold: (key: string, value: any) -> (),
	Has: (key: string, value: any) -> boolean,
	Send: () -> (),
}

local Tables = {}

local function isSame(one: any, other: any): boolean
	if type(one) ~= "table" or type(other) ~= "table" then return one == other end
	for key, item in one do
		if not isSame(item, other[key]) then return false end
	end
	for key in other do
		if one[key] == nil then return false end
	end
	return true
end

-- `send` passes on what became of a table, and `lost` says why one couldn't be.
function Tables.New(send: Send, lost: (key: string, problem: any) -> ()): Tables
	-- Weak, since only code that still has a table can change it.
	local held: { [any]: Held } = setmetatable({}, { __mode = "k" }) :: any
	-- When each came, since an old table of a key may have changes that a newer one must not lose to.
	local came: { [any]: number } = setmetatable({}, { __mode = "k" }) :: any
	local count = 0
	-- Changed ones must live until they are sent, even when a newer value has taken their place.
	local kept: { [any]: boolean } = {}
	local own = {}

	function own.Hold(key: string, value: any)
		if type(value) ~= "table" then return end
		kept[value] = true
		local under: Held = held[value] or {}
		if under[key] ~= nil then return end
		local converts, plain = pcall(Serialize.ToJsonValue, value)
		if not converts then return end
		under[key] = plain
		held[value] = under
		count += 1
		came[value] = count
	end

	function own.Has(key: string, value: any): boolean
		return held[value] ~= nil and held[value][key] ~= nil
	end

	function own.Send()
		table.clear(kept)
		local values = {}
		for value in held do
			table.insert(values, value)
		end
		table.sort(values, function(one, other)
			return came[one] < came[other]
		end)
		for _, value in values do
			local under = held[value]
			local converts, now = pcall(Serialize.ToJsonValue, value)
			for key, was in table.clone(under) do
				if converts and isSame(now, was) then continue end
				under[key] = if converts then now else nil
				local isSent, problem = converts, now
				if converts then isSent, problem = pcall(send, key, value, was) end
				if isSent then continue end
				-- It would fail the same way each time.
				under[key] = nil
				lost(key, problem)
			end
		end
	end

	return own
end

return Tables
