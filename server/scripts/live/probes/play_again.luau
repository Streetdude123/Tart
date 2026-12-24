-- Plays a test for each of ARGS.players, as soon as Studio takes it after the one before.
local tests = game:GetService("StudioTestService")
task.spawn(function()
	for round, players in ARGS.players do
		local giveUpAt = os.clock() + 20
		local function play()
			if players > 1 then
				tests:ExecuteMultiplayerTestAsync(players, { round = round })
			else
				tests:ExecutePlayModeAsync({ round = round })
			end
		end
		while not pcall(play) do
			if os.clock() > giveUpAt then return end
			task.wait()
		end
	end
end)
return true
