-- Do breakpoints that never stop count calls and time ranges the way Lib/Marker.luau relies on? Run it in a
-- running playtest: pass the file to execute as `luau`, with `code`
--   return (await gizmo.run_luau({ code: luau, context: "server", vm: "plugin", format: "json", timeoutSeconds: 60 })).data.value
-- and once more with context "client" here and in CONTEXT.
-- Pass: perCall = 50, loopLine = 1, start and stop = 1, returned = "ok", logged = 0, left = 0, sourceSame = true.
-- moved says where a breakpoint lands when its line has no code: `end`, blank and comment lines should all
-- slide down, never up. hitUs is what one hit costs. tool is the whole of profile_scripts: `Inner` should have
-- 10 times the calls of `Run`, and the section as many runs as `Run` has calls.

local CONTEXT = "server"
local Debugger = game:GetService("ScriptDebuggerService")

local SOURCE = [[
local Probe = {}
local function Inner(x)
	local y = x + 1
	return y
end
function Probe.Run(n)
	local total = 0
	for i = 1, n do
		total += Inner(i)
	end

	-- a comment
	local result = "ok"
	return result, total
end
return Probe
]]
local PATH = "ReplicatedStorage.GizmoMarksProbe"

local module = gizmo.Make("ModuleScript", { Name = "GizmoMarksProbe", Source = SOURCE }, game:GetService("ReplicatedStorage"))

local function inGame(code)
	local ok, text, data = gizmo.Tool("run_luau", { code = code, context = CONTEXT, format = "json", _quiet = true })
	assert(ok and data and data.ok, text)
	return data.value
end

local function mark(line, name)
	return Debugger:AddBreakpoint(module, {
		Line = line,
		Condition = `_G.GizmoProbe ~= nil and _G.GizmoProbe("{name}")`,
		ContinueExecution = true,
	})
end

local report = { moved = {} }
local ran, problem = pcall(function()
	-- Required before anything is set, as a running game's scripts are.
	inGame(`require(game.{PATH})`)
	inGame([[
		local hits = {}
		_G.GizmoHits = hits
		_G.GizmoProbe = function(name) hits[name] = (hits[name] or 0) + 1 return false end
	]])

	for name, line in { ["end"] = 10, blank = 11, comment = 12 } do
		local result = mark(line, "moved")
		report.moved[name] = `{line} -> {result.Line} verified={result.Verified} {result.Message}`
		Debugger:RemoveBreakpoint(module, result.Line)
	end

	local lines = { perCall = 3, start = 8, loopLine = 9, stop = 13 }
	for name, line in lines do
		local result = mark(line, name)
		assert(result.Verified and result.Line == line, `line {line} went to {result.Line}: {result.Message}`)
	end
	local loggedBefore = #game:GetService("LogService"):GetLogHistory()
	report.returned = inGame(`return (require(game.{PATH}).Run(50))`)
	report.logged = #game:GetService("LogService"):GetLogHistory() - loggedBefore
	for name, count in inGame("return _G.GizmoHits") do
		report[name] = count
	end

	local TIMED = `local run = require(game.{PATH}).Run local t = os.clock() run(20000) return os.clock() - t`
	local marked = inGame(TIMED)
	for _, line in lines do
		Debugger:RemoveBreakpoint(module, line)
	end
	report.hitUs = (marked - inGame(TIMED)) / 20000 * 1e6

	inGame("table.clear(_G.GizmoHits)")
	inGame(`require(game.{PATH}).Run(5)`)
	report.left = 0
	for _, count in inGame("return _G.GizmoHits") do
		report.left += count
	end

	local _, text = gizmo.Tool("profile_scripts", {
		context = CONTEXT,
		dump = false,
		autoSections = { PATH },
		sections = { { script = PATH, fromLine = 8, toLine = 10, label = "loop" } },
		targets = {
			{
				label = "Run",
				setup = `local run = require(game.{PATH}).Run return function() run(10) end`,
				calls = 60,
				seconds = 1,
			},
		},
	})
	report.tool = string.sub(tostring(text), 1, 900)
	report.sourceSame = module.Source == SOURCE
end)
report.problem = if ran then nil else tostring(problem)
inGame("_G.GizmoProbe = nil _G.GizmoHits = nil")
module:Destroy()
return report
