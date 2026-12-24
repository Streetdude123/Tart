-- Does ScriptProfilerService time the game's functions the way Lib/Sampler.luau relies on? Run it in a running
-- playtest: pass the file to execute as `luau`, with `code`
--   return (await gizmo.run_luau({ code: luau, context: "server", vm: "plugin", format: "json", timeoutSeconds: 60 })).data.value
-- and once more with context "client" here and in CONTEXT.
-- Pass: problem is nil, spinMs is 180-240, calls names GizmoSpin, pluginMs is 80 or more, pluginListed is false
-- and slowdown is under 1.1. mpProblem only says whether LibMP is in the place.

local CONTEXT = "server"
local Profile = gizmo.Profile

local GAME_SPIN = [[
local function GizmoSpin()
	local ends, n = os.clock() + 0.2, 0
	while os.clock() < ends do n += math.sqrt(n + 1) end
	return n
end
GizmoSpin()
]]
local WORK = [[
local started, n = os.clock(), 0
local function step(i) return math.sqrt(i) end
for i = 1, 3e6 do n += step(i) end
return os.clock() - started
]]

local function inGame(code)
	local ok, text, data = gizmo.Tool("run_luau", { code = code, context = CONTEXT, format = "json", _quiet = true })
	assert(ok and data and data.ok, text)
	return data.value
end

local function GizmoPluginSpin()
	local ends, n = os.clock() + 0.1, 0
	while os.clock() < ends do
		n += math.sqrt(n + 1)
	end
	return n
end

local report = {}
local startedAt = os.clock()
local _, mpProblem = Profile.Capture(32, function()
	inGame(GAME_SPIN)
	GizmoPluginSpin()
end)
report.mpProblem = mpProblem
report.captureSeconds = os.clock() - startedAt

local samples = Profile.LastSamples
report.problem = samples.problem
report.luauMs, report.pluginMs, report.windowMs = samples.luauMs, samples.pluginMs, samples.windowMs
report.pluginListed = false
for _, row in samples.functions do
	if row.name == "GizmoSpin" then
		report.spinMs, report.calls = row.totalMs, `{row.name} {row.script}:{row.line}`
	elseif row.name == "GizmoPluginSpin" then
		report.pluginListed = true
	end
end

local function best()
	local least = math.huge
	for _ = 1, 5 do
		least = math.min(least, inGame(WORK))
	end
	return least
end
local alone = best()
local sampled
Profile.Capture(32, function()
	sampled = best()
end)
report.slowdown = sampled / alone
return report
