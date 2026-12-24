-- Does run_luau still catch everything a snippet prints, and what does waiting for it cost? Studio decides
-- when MessageOut fires, so run this after a Studio update. Start a playtest, then pass this file to execute as
-- `luau`, with `code`
--   return (await tart.run_luau({ code: luau, context: "plugin", format: "json", timeoutSeconds: 60 })).data.value
-- For the edit session, set CONTEXTS to { "plugin" }.
-- Pass: lost = 0 in each context, and callMs is a frame or so, which is how long a deferred thread waits.

local CONTEXTS = { "server", "client" }
local ROUNDS = 500
-- Rounds whose code waits first, half on task.wait and half on an answer from the server.
local WAITING_ROUNDS = 100
-- Rounds timed, of each kind, one after another: calls that race each other also wait for each other.
local TIMED_ROUNDS = 50
-- Calls in flight at once in each context.
local LANES = 3

local LINES = { "direct", "warn", "error", "deferred", "nested", "signal", "game" }
local CODE = [[
local function say(text) print("TAG" .. text .. ";") end
tart.state.gameCode = tart.state.gameCode
	or require(tart.Make("ModuleScript", { Source = "return function(text) print(text) end" }))
say("direct")
warn("TAGwarn;")
tart.state.gameCode("TAGgame;")
task.spawn(function() error("TAGerror;") end)
task.defer(function() say("deferred") task.defer(say, "nested") end)
local event = Instance.new("BindableEvent")
event.Event:Connect(say)
event:Fire("signal")
]]

local function call(context, code, quiet)
	local startedAt = os.clock()
	local ok, text, data = tart.Tool("run_luau", { code = code, context = context, format = "json", _quiet = quiet })
	assert(ok and data, text)
	return (os.clock() - startedAt) * 1000, table.concat(data.logs or {}, "\n")
end

local function summarize(samples)
	table.sort(samples)
	local function at(share)
		return math.round(samples[math.max(1, math.ceil(#samples * share))] * 10) / 10
	end
	return { median = at(0.5), p95 = at(0.95), max = at(1) }
end

local function check(context)
	local report = { rounds = 0, lines = 0, lost = 0, missing = {} }
	local waits = {
		"task.wait() ",
		`tart.Tool("run_luau", \{ code = "return 1", context = "{context}", _quiet = true }) `,
	}
	local loud, quiet = {}, {}
	for round = 1, TIMED_ROUNDS do
		table.insert(quiet, (call(context, "return nil", true)))
		table.insert(loud, (call(context, string.gsub(CODE, "TAG", `timed-{context}-{round}-`), nil)))
	end

	local nextRound, running = 1, LANES
	local function lane()
		while nextRound <= ROUNDS + WAITING_ROUNDS and not report.failure do
			local round = nextRound
			nextRound += 1
			local tag = `settle-{context}-{round}-`
			local wait = if round > ROUNDS then waits[round % 2 + 1] else ""
			local _, logs = call(context, wait .. string.gsub(CODE, "TAG", tag), nil)
			report.rounds += 1
			for _, line in LINES do
				report.lines += 1
				if string.find(logs, `{tag}{line};`, 1, true) then continue end
				report.lost += 1
				if #report.missing < 10 then table.insert(report.missing, `{wait}{tag}{line}`) end
			end
		end
	end
	for _ = 1, LANES do
		task.spawn(function()
			local ok, problem = pcall(lane)
			if not ok then report.failure = tostring(problem) end
			running -= 1
		end)
	end
	while running > 0 do
		task.wait()
	end
	if report.failure then return report end
	report.callMs, report.quietCallMs = summarize(loud), summarize(quiet)
	report.settleMs = report.callMs.median - report.quietCallMs.median
	return report
end

local startedAt = os.clock()
local reports, left = {}, #CONTEXTS
for _, context in CONTEXTS do
	task.spawn(function()
		local ok, result = pcall(check, context)
		reports[context] = if ok then result else { failure = tostring(result) }
		left -= 1
	end)
end
while left > 0 do
	task.wait()
end
reports.seconds = math.round(os.clock() - startedAt)
return reports
