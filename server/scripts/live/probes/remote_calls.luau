local remotes = game:GetService("ReplicatedStorage"):WaitForChild("Remotes")
local _, note = gizmo.Remotes.WatchAll(remotes)
local seen: { [string]: string } = {}
local function look()
	for _, call in gizmo.Remotes.Calls() do
		seen[string.match(call.remote, "[^%.]+$") :: string] = `{call.args} -> {call.results or "?"}`
	end
end
local deadline = os.clock() + 3
repeat
	task.wait(0.1)
	look()
until (seen.Named and seen.Anonymous and seen.Plain) or os.clock() > deadline
return { note = note, named = seen.Named, anonymous = seen.Anonymous, plain = seen.Plain }
