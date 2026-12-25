-- Is Studio's first link to a new test late enough for playtest's scripts to put the original Source back? Run it from
-- Studio with no playtest open, in a throwaway place: it adds one Script and removes it again. Pass the file to
-- execute as `luau`, with `code`
--   return (await tart.run_luau({ code: luau, format: "json", timeoutSeconds: 60 })).data.value
-- and again with PLAYERS = 2. Stop the playtest afterwards.
-- Pass: running = "new", source = "same", tagged = 0, and writtenSeconds is about when the first link comes.

local PLAYERS = 1
local ServerScriptService = game:GetService("ServerScriptService")

local OLD = `workspace:SetAttribute("TartSwapProbe", "old")`
local NEW = `workspace:SetAttribute("TartSwapProbe", "new")`
local probe = tart.Make("Script", { Name = "TartSwapProbe", Source = OLD }, ServerScriptService)

local report = {}
local writtenAt
local changed = probe:GetPropertyChangedSignal("Source"):Connect(function()
	if probe.Source == OLD then
		report.writtenSeconds = writtenAt and os.clock() - writtenAt
	else
		writtenAt = os.clock()
	end
end)
local ran, problem = pcall(function()
	local ok, text = tart.Tool("playtest", {
		action = "start",
		players = PLAYERS,
		scripts = { { script = "ServerScriptService.TartSwapProbe", source = NEW } },
	})
	assert(ok, text)
	local _, _, data = tart.Tool("run_luau", {
		format = "json",
		context = "server",
		code = `return workspace:GetAttribute("TartSwapProbe")`,
	})
	report.running = data and data.value
end)
report.problem = if ran then nil else tostring(problem)
report.source = if probe.Source == OLD then "same" else probe.Source
report.tagged = #game:GetService("CollectionService"):GetTagged("TartReplaced")
changed:Disconnect()
probe:Destroy()
return report
