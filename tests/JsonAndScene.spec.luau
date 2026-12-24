--!strict

local Serialize = require("../src/plugin/Exec/Serialize")
local Scene = require("../src/plugin/Lib/Scene")

local Spec: { [string]: () -> () } = {}

function Spec.ToJsonValueHandlesCyclesAndSpecialNumbers()
	local cyclic: { [string]: any } = { name = "root" }
	cyclic.self = cyclic

	local deep: any = { v = 1 }
	for _ = 1, 8 do
		deep = { next = deep }
	end

	local out = Serialize.ToJsonValue({
		cyc = cyclic,
		deep = deep,
		nan = 0 / 0,
		posInf = math.huge,
		negInf = -math.huge,
		arr = { 10, 20, 30 },
	})

	assert(out.cyc.self == "<cycle>", `expected <cycle>, got {tostring(out.cyc.self)}`)
	assert(out.nan == "NaN", `expected NaN, got {tostring(out.nan)}`)
	assert(out.posInf == "inf", `expected inf, got {tostring(out.posInf)}`)
	assert(out.negInf == "-inf", `expected -inf, got {tostring(out.negInf)}`)
	assert(out.arr[2] == 20, "expected array element 20")

	local cur = out.deep
	for _ = 1, 8 do
		cur = cur.next
	end
	assert(cur.v == 1, "nested data was cut")
end

function Spec.AScriptGetsEveryItemOrAnError()
	local list: { number } = table.create(5000, 1)
	local named: { [string]: number } = {}
	for index = 1, 5000 do
		named[`k{index}`] = index
	end
	local out = Serialize.ToJsonValue({ list = list, named = named })
	assert(#out.list == 5000 and out.list[5000] == 1, `{#out.list} of 5000 items`)
	assert(out.named.k1 == 1 and out.named.k5000 == 5000 and out.named.__truncated == nil, "keys were cut")

	-- One table shared 2^30 ways holds no cycle, and is small until it's written out.
	local shared: any = table.create(1000, 1)
	for _ = 1, 30 do
		shared = { shared, shared }
	end
	local started: number = os.clock()
	local ok: boolean, problem: any = pcall(Serialize.ToJsonValue, shared)
	assert(not ok and string.find(problem, "more than 1000000 entries", 1, true), tostring(problem))
	assert(os.clock() - started < 5, "took too long to refuse")

	local deep: any = {}
	for _ = 1, 200 do
		deep = { deep }
	end
	ok, problem = pcall(Serialize.ToJsonValue, deep)
	assert(not ok and string.find(problem, "tables deep", 1, true), tostring(problem))
end

function Spec.SceneLintDetectsFloatingUnanchoredOverlapAndOutOfBounds()
	local function makePart(name: string, x: number, y: number, z: number, sx: number, sy: number, sz: number, anchored: boolean?)
		return {
			Name = name,
			path = `Workspace.Fixture.{name}`,
			Position = { X = x, Y = y, Z = z },
			Size = { X = sx, Y = sy, Z = sz },
			Anchored = if anchored == nil then true else anchored,
			CanCollide = true,
		}
	end

	local fixture = {
		makePart("Floor", 0, 1, 0, 40, 2, 40, true),
		makePart("Pillar", 0, 7, 0, 4, 10, 4, true), -- sits on Floor (minY=2 == Floor maxY=2)
		makePart("PillarDup", 0, 7, 0, 4, 10, 4, true), -- 100% overlap with Pillar
		makePart("Floater", 15, 30, 15, 2, 2, 2, true), -- floating far above Floor
		makePart("Loose", -10, 3, 0, 2, 2, 2, false), -- unanchored
		makePart("FarAway", 6000, 1, 0, 2, 2, 2, true), -- out of bounds
	}

	local report = Scene.Lint(fixture, { groundY = 0 })
	assert(report.summary.parts == 6, `expected 6 parts, got {report.summary.parts}`)
	assert(report.summary.unanchored == 1, `expected 1 unanchored, got {report.summary.unanchored}`)
	assert(report.summary.overlaps >= 1, `expected >= 1 overlap, got {report.summary.overlaps}`)
	assert(report.summary.floating == 1, `expected 1 floating, got {report.summary.floating}`)
	assert(report.summary.outOfBounds == 1, `expected 1 outOfBounds, got {report.summary.outOfBounds}`)
end

return Spec
