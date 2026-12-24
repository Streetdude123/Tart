--!strict

local loadPlugin = require("./loadPlugin")

local Equiv = loadPlugin("Lib/Equiv")

local Spec = {}

local function check(old: () -> any, new: () -> any): any
	return Equiv.Check(old, new, function(): { any }
		return {}
	end, { n = 1, probes = false })
end

local function returning(value: any): () -> any
	return function(): any
		return value
	end
end

Spec["a number that became NaN or infinite is a mismatch"] = function()
	for _, pair in { { 5, 0 / 0 }, { 0 / 0, 5 }, { 5, math.huge }, { math.huge, -math.huge } } do
		assert(not check(returning(pair[1]), returning(pair[2])).passed, `{pair[1]} passed for {pair[2]}`)
	end
	for _, value in { 0 / 0, math.huge, 5 } do
		assert(check(returning(value), returning(value)).passed, `{value} isn't itself`)
	end
	assert(check(returning(1), returning(1 + 1e-12)).passed)
end

Spec["a table returned twice is compared with both of its counterparts"] = function()
	local shared = { v = 1 }
	assert(not check(returning({ shared, shared }), returning({ { v = 1 }, { v = 2 } })).passed)
	local loop, other: any = {}, {}
	loop.own, other.own = loop, other
	assert(check(returning(loop), returning(other)).passed)
end

Spec["error objects are compared by what they hold, and messages without their line"] = function()
	local function raising(problem: any): () -> any
		return function(): any
			error(problem, 0)
		end
	end
	assert(check(raising({ code = 1 }), raising({ code = 1 })).passed)
	assert(not check(raising({ code = 1 }), raising({ code = 2 })).passed)
	assert(check(raising("A.B:12: broke"), raising("A.C:7: broke")).passed)
	assert(not check(raising("A.B:12: broke"), raising("A.B:12: bent")).passed)
end

return Spec
