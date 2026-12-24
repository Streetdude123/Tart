-- Starts a test as a person does, so nothing of Tart's touches its debugger. Noisy fails before any plugin is there,
-- which would freeze a test that already breaks on errors, so ARGS.noisy says whether it runs.
game:GetService("ServerScriptService").Fixture.Noisy.Enabled = ARGS.noisy
if ARGS.start then
	task.spawn(function()
		local service = game:GetService("StudioTestService")
		service:ExecutePlayModeAsync({})
	end)
end
return true
