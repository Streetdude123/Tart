-- The RemoteFunction calls this side answered in a watched playtest, waiting until each of ARGS.wanted has a result.
local seen: { [string]: any } = {}
local deadline = os.clock() + 5
repeat
	task.wait(0.1)
	for _, call in gizmo.Remotes.Calls() do
		local name = string.match(call.remote, "[^%.]+$") :: string
		if not (seen[name] and seen[name].results) then
			seen[name] = { direction = call.direction, args = call.args, results = call.results, problem = call.error or call.why }
		end
	end
	local missing = false
	for _, name in ARGS.wanted do
		missing = missing or not (seen[name] and seen[name].results)
	end
until not missing or os.clock() > deadline
return seen
