-- Does run_luau still catch everything a snippet prints, and what does waiting for it cost? Studio decides
-- when MessageOut fires, so run this after a Studio update: pass the file to execute as `luau`, with `code`
--   return (await gizmo.run_luau({ code: luau, format: "json", timeoutSeconds: 60 })).data.value
-- For a running game, set CONTEXT to "server" or "client".
-- Pass: lost = 0. With a websocket, settleMs.median is well under a frame.

local CONTEXT = "plugin"
local ROUNDS = 40

local CASES = {
	{ name = "direct", lines = 1, code = `print("TAG1;")` },
	{ name = "burst", lines = 40, code = `for line = 1, 40 do print("TAG" .. line .. ";") end` },
	{ name = "spawnedError", lines = 1, code = `task.spawn(function() error("TAG1;") end)` },
	{ name = "deferred", lines = 1, code = `task.defer(function() print("TAG1;") end)` },
	{
		name = "nested",
		lines = 3,
		code = `task.defer(function() print("TAG1;") task.defer(function() print("TAG2;") `
			.. `task.defer(function() print("TAG3;") end) end) end)`,
	},
}

local function call(code, quiet)
	local startedAt = os.clock()
	local ok, text, data = gizmo.Tool("run_luau", { code = code, context = CONTEXT, format = "json", _quiet = quiet })
	local elapsed = (os.clock() - startedAt) * 1000
	assert(ok and data, text)
	return elapsed, table.concat(data.logs or {}, "\n")
end

local function summarize(samples)
	table.sort(samples)
	local function at(share)
		return math.round(samples[math.max(1, math.ceil(#samples * share))] * 10) / 10
	end
	return { median = at(0.5), p95 = at(0.95), max = at(1) }
end

local report = { context = CONTEXT, rounds = ROUNDS, lines = 0, lost = 0, cases = {} }
for _, case in CASES do
	report.cases[case.name] = { lost = 0 }
end

local withWait, withoutWait, settle = {}, {}, {}
for round = 1, ROUNDS do
	local quietMs = call("return nil", true)
	table.insert(withoutWait, quietMs)
	for _, case in CASES do
		local tag = `settle-{case.name}-{round}-`
		local elapsed, logs = call((string.gsub(case.code, "TAG", tag)), nil)
		table.insert(withWait, elapsed)
		table.insert(settle, elapsed - quietMs)
		for line = 1, case.lines do
			report.lines += 1
			if not string.find(logs, `{tag}{line};`, 1, true) then
				report.lost += 1
				report.cases[case.name].lost += 1
			end
		end
	end
end

report.callMs = summarize(withWait)
report.quietCallMs = summarize(withoutWait)
report.settleMs = summarize(settle)
return report
