--!strict

local expectContains = require("./expectContains")
local loadPlugin = require("./loadPlugin")

local Spec = {}

local Verdict = loadPlugin("Lib/Verdict")

local NO_FREEZES = { count = 0, worstMs = 0, totalMs = 0 }

local function side(more: { [string]: any }?): any
	local made: { [string]: any } = {
		seconds = 4, scriptMs = 1, physicsMs = 0.5, freezes = NO_FREEZES, scripts = {}, movers = {},
		received = 3, sent = 1, remoteFunctions = {}, invokers = {}, draws = 60, undrawn = 1, maySendDrawn = true, heard = {}, changes = {}, jerky = {},
		triangles = 80_000, drawCalls = 90, drawers = {}, interfaceCalls = 20, interfaces = {}, growing = {}, notes = {},
	}
	for key, value in more or {} do
		made[key] = value
	end
	return made
end

local function culprit(name: string, amount: string, weight: number?): any
	return { name = name, amount = amount, weight = weight or 1 }
end

local function arrival(name: string, amount: string, kb: number, pace: number): any
	return { name = name, amount = amount, weight = kb, pace = pace }
end

local function lineWith(text: string, wanted: string): string
	for _, line in string.split(text, "\n") do
		if string.find(line, wanted, 1, true) then return line end
	end
	error(`no line has "{wanted}": {text}`)
end

local function lacks(text: string, unwanted: string)
	assert(not string.find(text, unwanted, 1, true), text)
end

Spec["what is furthest over its own limit comes first, not the biggest number"] = function()
	local text = Verdict.Describe(side({ scriptMs = 12 }), side({ physicsMs = 10, received = 300 }))
	local lines = string.split(text, "\n")
	assert(lines[1] == "laggy, worst first (4s):", lines[1])
	expectContains(lines[2], "1. network to each player 300 KB/s")
	expectContains(lines[3], "2. physics 10 ms a frame on the client")
	expectContains(lines[4], "3. server scripts 12 ms")
	expectContains(lines[5], "client scripts 12%")
	lacks(lines[5], "physics")
end

Spec["a healthy game gets one line, what is fine and what to do next"] = function()
	local lines = string.split(Verdict.Describe(side(), side()), "\n")
	assert(#lines == 3 and lines[1] == "no cause of lag found in 4s", table.concat(lines, "\n"))
	expectContains(lines[2], "fine, by share of the healthy limit: drawing 18%")
	expectContains(lines[3], "run this while it happens")
end

Spec["one long frame isn't a freeze, and two are, blamed on the scripts that filled them"] = function()
	local scripts = { culprit("S.Brain:12 think", "4.0 ms", 900) }
	local function frozen(count: number): string
		return Verdict.Describe(side(), side({ scriptMs = 4, scripts = scripts, freezes = { count = count, worstMs = 400, totalMs = 400 * count } }))
	end
	lacks(frozen(1), "freezes")
	assert(lineWith(frozen(2), "freezes") == "1. freezes 2 times, up to 400 ms (healthy: under 50 ms): S.Brain:12 think", frozen(2))
end

Spec["a freeze by the scripts that are already too slow is told with them, and lifts them"] = function()
	local text = Verdict.Describe(
		side({ scriptMs = 12, scripts = { culprit("S.Brain:12 think", "10 ms", 900) }, freezes = { count = 2, worstMs = 400, totalMs = 800 } }),
		side({ physicsMs = 15 })
	)
	local lines = string.split(text, "\n")
	assert(lines[2] == "1. server scripts 12 ms a frame, freezing 2 times, up to 400 ms (healthy: under 8.0 ms): S.Brain:12 think 10 ms", lines[2])
	expectContains(lines[3], "2. physics")
	lacks(text, "freezes")
end

Spec["a freeze that scripts don't explain says so"] = function()
	local text = Verdict.Describe(side(), side({ scripts = { culprit("S.Brain:12 think", "1.0 ms") }, freezes = { count = 3, worstMs = 900, totalMs = 2_000 } }))
	expectContains(lineWith(text, "freezes"), "): not a script's work")
	lacks(text, "S.Brain")
end

Spec["one long frame on one side doesn't hide the other's freezes"] = function()
	local text = Verdict.Describe(side({ freezes = { count = 1, worstMs = 900, totalMs = 900 } }), side({ freezes = { count = 5, worstMs = 120, totalMs = 600 } }))
	expectContains(text, "freezes 5 times, up to 120 ms")
end

Spec["a leak both sides see is named once, beside one only a client has"] = function()
	local text = Verdict.Describe(
		side({ growing = { culprit("S.Shop", "3.0 MB (+2.0 MB)", 9) } }),
		side({ growing = { culprit("P.Hud", "2.0 MB (+0.9 MB)", 4), culprit("S.Shop", "1.0 MB (+0.9 MB)", 4) } })
	)
	expectContains(text, "1. memory keeps growing: S.Shop 3.0 MB (+2.0 MB); P.Hud 2.0 MB (+0.9 MB)")
	assert(select(2, string.gsub(text, "S%.Shop", "")) == 1, text)
end

Spec["what each side noted is shown, also when all is well"] = function()
	local text = Verdict.Describe(side({ notes = { "from the server" } }), side({ notes = { "from the client" } }))
	expectContains(text, "\nfrom the server\nfrom the client")
end

Spec["remotes and changes are blamed for the way they go"] = function()
	local text = Verdict.Describe(
		side({ heard = { arrival("RS.Aim", "fired 60 times/s", 79, 60) }, changes = { culprit("Workspace.Door", "moved 60 times/s", 40) } }),
		side({ received = 90, heard = { arrival("RS.Effects", "fired 90 times/s", 50, 60) } })
	)
	expectContains(lineWith(text, "network to each player"), "90 KB/s (healthy: under 50): RS.Effects fired 90 times/s; Workspace.Door moved 60 times/s")
	expectContains(lineWith(text, "network from each player"), "about 79 KB/s (healthy: under 50): RS.Aim")
	lacks(lineWith(text, "network from each player"), "RS.Effects")
end

Spec["a remote that arrives as often as the client draws is sent for each picture, and one on a timer isn't"] = function()
	local server = side({ heard = { arrival("RS.Aim", "fired 15 times/s", 15, 15.4), arrival("RS.Tick", "fired 20 times/s", 14, 20) } })
	local function sent(client: { [string]: any }): string
		client.draws = 15
		return Verdict.Describe(server, side(client))
	end
	local text = sent({ undrawn = 4 })
	expectContains(text, "network from each player about 74 KB/s (healthy: under 50): RS.Aim fired 15 times/s, and more at 60 draws a second; RS.Tick fired 20 times/s\n")
	lacks(sent({ undrawn = 4, maySendDrawn = false }), "RS.Aim")
	lacks(sent({ undrawn = 1 }), "RS.Aim")
end

Spec["a client that drew nothing isn't judged on drawing or interface"] = function()
	local text = Verdict.Describe(side(), side({ draws = 0, triangles = 9e6, drawCalls = 9_000, interfaceCalls = 9_000 }))
	expectContains(text, "no cause of lag found")
	expectContains(text, "\ndrawing and interface not measured")
	local fine = lineWith(text, "fine, by share")
	lacks(fine, "drawing")
	lacks(fine, "interface")
end

Spec["a culprit under a fifth of the worst isn't named"] = function()
	local scripts = { culprit("S.Crumb", "1.9 ms", 19), culprit("S.Worst", "10 ms", 100), culprit("S.Second", "2.1 ms", 21) }
	local line = lineWith(Verdict.Describe(side({ scriptMs = 14, scripts = scripts }), side()), "server scripts")
	assert(string.match(line, "%): (.*)$") == "S.Worst 10 ms; S.Second 2.1 ms", line)
end

Spec["jerky motion has its own line, unless the network is already blamed on it"] = function()
	local server = side({ jerky = { culprit("Workspace.Lift", "") }, changes = { culprit("Workspace.Lift", "moved 60 times/s", 40) } })
	local calm = Verdict.Describe(server, side())
	expectContains(calm, "\nmay look jerky, as the server moves it: Workspace.Lift\n")
	local busy = Verdict.Describe(server, side({ received = 90 }))
	expectContains(busy, "Workspace.Lift moved 60 times/s")
	lacks(busy, "jerky")
end

Spec["jerky motion keeps its line when something else moves over the network"] = function()
	local server = side({ jerky = { culprit("Workspace.Lift", "") }, changes = { culprit("Workspace.Door", "moved 60 times/s", 40) } })
	expectContains(Verdict.Describe(server, side({ received = 90 })), "\nmay look jerky, as the server moves it: Workspace.Lift\n")
end

Spec["jerky motion keeps its line when the same thing is only blamed for drawing"] = function()
	local server = side({ jerky = { culprit("Workspace.Lift", "") } })
	local client = side({ triangles = 900_000, drawers = { culprit("Workspace.Lift", "800k triangles in 1 draw calls") } })
	expectContains(Verdict.Describe(server, client), "\nmay look jerky, as the server moves it: Workspace.Lift\n")
end

Spec["an answer with one culprit stays short"] = function()
	local text = Verdict.Describe(
		side({ scriptMs = 23.4, scripts = { culprit("findTarget ServerScriptService.Zombies.Brain:112", "19.2 ms, mostly Raycast") } }),
		side({ received = 12, triangles = 412_000, drawCalls = 380 })
	)
	expectContains(text, "1. server scripts 23 ms a frame (healthy: under 8.0 ms): findTarget ServerScriptService.Zombies.Brain:112 19.2 ms, mostly Raycast")
	assert(#text < 500, `{#text} characters: {text}`)
end

Spec["traffic that no remote or change explains is put down to who calls RemoteFunctions, or said to be unexplained"] = function()
	local poll = culprit("poll Shop:3", "", 2)
	expectContains(Verdict.Describe(side(), side({ received = 200, invokers = { poll } })), "poll Shop:3 calling a RemoteFunction")
	expectContains(Verdict.Describe(side(), side({ received = 200, remoteFunctions = { "RS.Buy" } })), "something else, like a RemoteFunction (RS.Buy)")
	local changes = { culprit("Workspace.Door", "moved 60 times/s", 150) }
	lacks(Verdict.Describe(side({ changes = changes }), side({ received = 200, invokers = { poll } })), "poll")
end

Spec["a change that may well make up most of the traffic isn't put behind a guess"] = function()
	local function said(weight: number, seen: any): string
		seen.received = 200
		return Verdict.Describe(side({ changes = { culprit("Workspace.House", "new Part 7k times/s", weight) } }), side(seen))
	end
	local poll = { culprit("poll Shop:3", "", 2) }
	lacks(said(80, {}), "something else")
	lacks(said(80, { invokers = poll }), "poll")
	expectContains(said(20, {}), "50): something else")
	expectContains(said(20, { invokers = poll }), "50): poll Shop:3 calling a RemoteFunction")
end

Spec["what a client sends counts, but not its receipts for what it got"] = function()
	expectContains(Verdict.Describe(side(), side({ sent = 90 })), "network from each player about 88 KB/s")
	lacks(Verdict.Describe(side(), side({ received = 1_000, sent = 540 })), "from each player about")
end

return Spec
