--!strict

local ContextStore = require("../src/plugin/Bridge/ContextStore")

local Spec = {}

Spec["an older broadcast that lands late changes nothing"] = function()
	ContextStore.Clear(10)
	ContextStore.Set("key", "new", 12)
	ContextStore.Set("key", "old", 11)
	assert(ContextStore.values.key == "new", "the older write won")
	ContextStore.Set("stale", 1, 9)
	assert(ContextStore.values.stale == nil, "a write from before the clear came back")
end

Spec["a clear keeps writes newer than itself"] = function()
	ContextStore.Clear(20)
	ContextStore.Set("early", 1, 21)
	ContextStore.Set("late", 2, 23)
	ContextStore.Clear(22)
	assert(ContextStore.values.early == nil and ContextStore.values.late == 2, "the clear took the wrong keys")
end

Spec["a waiter hears the next real value once, unless called off"] = function()
	ContextStore.Clear(30)
	local heard: { any } = {}
	ContextStore.OnNext("wanted", function(value: any)
		table.insert(heard, value)
	end)
	local cancel = ContextStore.OnNext("wanted", function()
		table.insert(heard, "cancelled")
	end)
	cancel()
	ContextStore.Set("wanted", nil, 31)
	ContextStore.Set("wanted", false, 32)
	ContextStore.Set("wanted", true, 33)
	assert(#heard == 1 and heard[1] == false, "expected exactly the first value")
end

return Spec
