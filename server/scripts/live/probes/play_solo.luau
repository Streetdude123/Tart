-- Plays solo as a person would, as soon as Studio is done with the test before.
local tests = game:GetService("StudioTestService")
task.spawn(function()
	local giveUpAt = os.clock() + 20
	while not pcall(tests.ExecutePlayModeAsync, tests, { from = "by hand" }) do
		if os.clock() > giveUpAt then return end
		task.wait()
	end
end)
return true
