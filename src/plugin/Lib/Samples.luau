--!strict

-- Reads what ScriptProfilerService collected: which Luau functions the CPU time went to. Engine-free, spec'd
-- in tests/. The JSON's layout is in create.roblox.com/docs/studio/optimization/scriptprofiler.

export type Function = {
	name: string,
	-- Where it's written. Neither is set for engine calls, garbage collection and profiler labels.
	script: string?,
	line: number?,
	ownMs: number,
	-- With everything it called.
	totalMs: number,
	-- The part of its own that ran because a frame was drawn.
	drawnMs: number,
	-- The function that spent the most of this one's own time by calling it.
	caller: string?,
}

export type Samples = {
	functions: { Function },
	windowMs: number,
	luauMs: number,
	-- Plugins, Tart's own included, are left out of everything above.
	pluginMs: number,
	everyMs: number,
	problem: string?,
}

local PLUGIN_FLAG = 2
local ENGINE_SOURCE = "[C]"
local DEFAULT_LIMIT = 8
local DRAWING: { [string]: boolean } = { PreRender = true, RenderStepped = true, ["RunService.BindToRenderStep"] = true }

local Samples = {}

function Samples.Failed(problem: string): Samples
	return { functions = {}, windowMs = 0, luauMs = 0, pluginMs = 0, everyMs = 0, problem = problem }
end

local function describe(raw: any): Function
	local source: string? = if raw.Source ~= "" then raw.Source else nil
	local name: string? = if raw.Name ~= "" then raw.Name else nil
	local line: number = raw.Line or 0
	local written = source ~= nil and source ~= ENGINE_SOURCE and line > 0
	return {
		name = name or (if written then "(anonymous)" else source or "?"),
		script = if written then source else nil,
		line = if written then line else nil,
		ownMs = 0,
		totalMs = 0,
		drawnMs = 0,
	}
end

function Samples.Where(row: Function): string
	return if row.script then `{row.name} {row.script}:{row.line}` else row.name
end

-- `profile` is the decoded JSON; `frequency` is what the profiler was started with.
function Samples.Read(profile: any, frequency: number): Samples
	if type(profile) ~= "table" or type(profile.Nodes) ~= "table" or type(profile.Functions) ~= "table" then
		return Samples.Failed("the script profiler's data isn't in a layout Tart knows")
	end
	local nodes: { any } = profile.Nodes
	local functions: { Function } = {}
	for id, raw in profile.Functions do
		functions[id] = describe(raw)
	end

	local pluginUs, luauUs = 0, 0
	local callers: { [number]: { [number]: number } } = {}
	local open: { [number]: number } = {}

	local function walk(nodeId: number, id: number?, parent: number?, isDrawing: boolean)
		local node = nodes[nodeId]
		if id and bit32.btest(profile.Functions[id].Flags or 0, PLUGIN_FLAG) then
			pluginUs += node.TotalDuration
			return
		end
		local children: { number } = node.NodeIds or {}
		local ownUs: number = node.TotalDuration
		for _, child in children do
			ownUs -= nodes[child].TotalDuration
		end
		ownUs = math.max(ownUs, 0)
		if id then
			local row = functions[id]
			luauUs += ownUs
			row.ownMs += ownUs / 1000
			if isDrawing then row.drawnMs += ownUs / 1000 end
			-- A call inside the same function's own call is already in the outer one's total.
			if (open[id] or 0) == 0 then row.totalMs += node.TotalDuration / 1000 end
			if parent then
				local from = callers[id] or {}
				from[parent] = (from[parent] or 0) + ownUs
				callers[id] = from
			end
			open[id] = (open[id] or 0) + 1
		end
		for index, child in children do
			walk(child, node.FunctionIds[index], id, isDrawing)
		end
		if id then open[id] -= 1 end
	end
	for _, category in profile.Categories or {} do
		walk(category.NodeId, nil, nil, DRAWING[category.Name] == true)
	end

	for id, from in callers do
		local most, mostUs = 0, -1
		for parent, spent in from do
			if spent > mostUs or (spent == mostUs and parent < most) then
				most, mostUs = parent, spent
			end
		end
		functions[id].caller = Samples.Where(functions[most])
	end

	local ran: { Function } = {}
	for _, row in functions do
		if row.totalMs > 0 then table.insert(ran, row) end
	end
	table.sort(ran, function(a, b)
		if a.ownMs ~= b.ownMs then return a.ownMs > b.ownMs end
		if a.totalMs ~= b.totalMs then return a.totalMs > b.totalMs end
		return Samples.Where(a) < Samples.Where(b)
	end)
	return {
		functions = ran,
		windowMs = (profile.SessionEndTime or 0) - (profile.SessionStartTime or 0),
		luauMs = luauUs / 1000,
		pluginMs = pluginUs / 1000,
		everyMs = 1000 / frequency,
	}
end

function Samples.Render(samples: Samples, limit: number?): string
	if samples.problem then return `functions not sampled: {samples.problem}` end
	local lines = {
		string.format(
			"Luau functions by own time (with calls), a sample every %gms: %.1fms of Luau in %.0fms",
			samples.everyMs,
			samples.luauMs,
			samples.windowMs
		) .. (if samples.pluginMs > 0 then string.format(", plugins' %.1fms left out", samples.pluginMs) else ""),
	}
	local rest, restMs = 0, 0
	for index, row in samples.functions do
		if index > (limit or DEFAULT_LIMIT) then
			rest += 1
			restMs += row.ownMs
			continue
		end
		local from = if row.script or not row.caller then "" else `, mostly from {row.caller}`
		table.insert(lines, string.format("  %.1fms (%.1f)  %s%s", row.ownMs, row.totalMs, Samples.Where(row), from))
	end
	if rest > 0 then table.insert(lines, string.format("  %.1fms  in %d more", restMs, rest)) end
	return table.concat(lines, "\n")
end

return Samples
