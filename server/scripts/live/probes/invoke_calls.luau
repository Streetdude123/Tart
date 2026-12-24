-- The calls this side heard in a watched playtest, waiting until each of ARGS.wanted is there and each of ARGS.answered has a result.
local seen: { [string]: any } = {}
-- Events are only heard once something watches them.
tart.Remotes.WatchAll(game:GetService("ReplicatedStorage"):WaitForChild("Remotes"))
local deadline = os.clock() + 5
repeat
	task.wait(0.1)
	for _, call in tart.Remotes.Calls() do
		local name = string.match(call.remote, "[^%.]+$") :: string
		if not (seen[name] and seen[name].results) then
			seen[name] = { direction = call.direction, args = call.args, results = call.results, problem = call.error or call.why }
		end
	end
	local missing = false
	for _, name in ARGS.wanted do
		missing = missing or not (seen[name] and (seen[name].results or not table.find(ARGS.answered, name)))
	end
until not missing or os.clock() > deadline
return seen
