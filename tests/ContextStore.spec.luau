--!strict

local ContextStore = require("../src/plugin/Bridge/ContextStore")

local Spec = {}

-- The store outlives each spec, so every one starts at a later point in the order.
local base = 0

local function fresh(): number
	base += 100
	ContextStore.Clear(base)
	return base
end

Spec["an older broadcast that lands late changes nothing"] = function()
	local start = fresh()
	ContextStore.Set("key", "new", start + 2)
	ContextStore.Set("key", "old", start + 1)
	assert(ContextStore.values.key == "new", "the older write won")
	ContextStore.Set("stale", 1, start - 1)
	assert(ContextStore.values.stale == nil, "a write from before the clear came back")
end

Spec["a clear keeps writes newer than itself"] = function()
	local start = fresh()
	ContextStore.Set("early", 1, start + 1)
	ContextStore.Set("late", 2, start + 3)
	ContextStore.Clear(start + 2)
	assert(ContextStore.values.early == nil and ContextStore.values.late == 2, "the clear took the wrong keys")
end

Spec["a waiter hears the next real value once, unless called off"] = function()
	local start = fresh()
	local heard: { any } = {}
	ContextStore.OnNext("wanted", function(value: any)
		table.insert(heard, value)
	end)
	local cancel = ContextStore.OnNext("wanted", function()
		table.insert(heard, "cancelled")
	end)
	cancel()
	ContextStore.Set("wanted", nil, start + 1)
	ContextStore.Set("wanted", false, start + 2)
	ContextStore.Set("wanted", true, start + 3)
	assert(#heard == 1 and heard[1] == false, "expected exactly the first value")
end

Spec["a write from here holds until the server has placed it among the others"] = function()
	local start = fresh()
	local settle = ContextStore.Write("mine", "here")
	ContextStore.Set("mine", "older", start + 1)
	assert(ContextStore.values.mine == "here", "an older write rolled ours back")
	settle(start + 2)
	assert(ContextStore.values.mine == "here", "an older write won once ours was placed")

	settle = ContextStore.Write("mine", "here again")
	ContextStore.Set("mine", "newer", start + 4)
	settle(start + 3)
	assert(ContextStore.values.mine == "newer", "a newer write was lost")

	settle = ContextStore.Write("mine", "too early")
	ContextStore.Clear(start + 6)
	settle(start + 5)
	assert(ContextStore.values.mine == nil, "a write from before the clear survived it")
end

Spec["listeners hear what others changed, and each key a clear takes, but not writes from here"] = function()
	local start = fresh()
	local heard: { string } = {}
	ContextStore.OnChange(function(key: string, value: any)
		table.insert(heard, `{key}={value}`)
	end)
	ContextStore.Set("theirs", 1, start + 1)
	ContextStore.Set("theirs", 0, start)
	ContextStore.Write("ours", 2)(start + 2)
	assert(table.concat(heard, " ") == "theirs=1", table.concat(heard, " "))
	ContextStore.Clear(start + 3)
	table.sort(heard)
	assert(table.concat(heard, " ") == "ours=nil theirs=1 theirs=nil", table.concat(heard, " "))
end

Spec["a write the server refused gives way to what the server holds, and listeners hear it"] = function()
	local start = fresh()
	local heard: { string } = {}
	ContextStore.OnChange(function(key: string, value: any)
		table.insert(heard, `{key}={value}`)
	end)
	ContextStore.Set("coins", 1, start + 1)
	local settle = ContextStore.Write("coins", 2)
	assert(ContextStore.values.coins == 2)
	settle(nil)
	assert(ContextStore.values.coins == 1, `still {ContextStore.values.coins}`)
	ContextStore.Write("new", 1)(nil)
	assert(ContextStore.values.new == nil)
	assert(table.concat(heard, " ") == "coins=1 coins=1 new=nil", table.concat(heard, " "))

	local first, second = ContextStore.Write("coins", 3), ContextStore.Write("coins", 4)
	first(start + 2)
	second(nil)
	assert(ContextStore.values.coins == 3, "the write before it was placed")
end

return Spec
