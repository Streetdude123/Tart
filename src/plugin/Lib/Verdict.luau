--!strict

-- Turns what Lib/Lag.luau measured in the server and in a client into why the game is laggy: every measure is a share of
-- what's healthy, worst first. Engine-free, spec'd in tests/.

export type Culprit = { name: string, amount: string, weight: number }

export type Side = {
	seconds: number,
	frames: number,
	-- Each a mean over the frames watched.
	scriptMs: number,
	physicsMs: number,
	-- Frames that took far longer than the rest.
	freezes: { count: number, worstMs: number, totalMs: number },
	-- Each list worst first, and weighed in what its measure is in.
	scripts: { Culprit },
	movers: { Culprit },
	-- KB a second. What arrives here is all of `received`, and `heard` is the part of it that came by remotes.
	received: number,
	physicsSent: number,
	-- Pictures drawn a second, how many times more there'd be if every frame were drawn, and how many times more this side
	-- would send then. The last is unknown when the sampler caught it sending nothing.
	draws: number,
	undrawn: number,
	sendsUndrawn: number?,
	heard: { Culprit },
	heardKb: number,
	heardPace: number,
	-- Only the server's go out to players.
	changes: { Culprit },
	-- Moved by the server's scripts, which players see in steps.
	jerky: { Culprit },
	triangles: number,
	drawCalls: number,
	drawers: { Culprit },
	interfaceCalls: number,
	interfaces: { Culprit },
	growing: { string },
	notes: { string },
}

type Finding = { share: number, name: string, amount: string, limit: string, culprits: { Culprit } }

-- Half a frame at 60 a second, as the other side, physics and drawing need the rest.
local SCRIPT_MS = 8
local FREEZE_MS = 50
-- Long given as Roblox's own advice for each player: https://devforum.roblox.com/t/1046078
local NETWORK_KB = 50
-- What a Roblox engineer advises for phones: https://devforum.roblox.com/t/3127146
local TRIANGLES = 500_000
local DRAW_CALLS = 500
local MOST_CULPRITS = 3
-- Next to the worst one, less than this isn't worth its words.
local WORTH = 0.2
local MOST_GROWING = 3
local NOTABLE = 0.1

local Verdict = {}

Verdict.FREEZE_MS = FREEZE_MS
Verdict.PHYSICS_MS = 5
Verdict.INTERFACE_CALLS = 150

function Verdict.Count(value: number): string
	if value >= 999_500 then return string.format("%.1fM", value / 1e6) end
	if value >= 9_950 then return string.format("%.0fk", value / 1e3) end
	return if value >= 1_000 then string.format("%.1fk", value / 1e3) else string.format("%.0f", value)
end

-- Those of the lists that are worth naming, worst first.
function Verdict.Worst(...: { Culprit }): { Culprit }
	local all: { Culprit } = {}
	for _, list in { ... } do
		table.move(list, 1, #list, #all + 1, all)
	end
	table.sort(all, function(a, b)
		if a.weight ~= b.weight then return a.weight > b.weight end
		return a.name < b.name
	end)
	local worst: { Culprit } = {}
	for _, culprit in all do
		if #worst == MOST_CULPRITS or culprit.weight < all[1].weight * WORTH then break end
		table.insert(worst, culprit)
	end
	return worst
end

-- The share of what a phone can draw.
function Verdict.Drawn(triangles: number, drawCalls: number): number
	return math.max(triangles / TRIANGLES, drawCalls / DRAW_CALLS)
end

local function ms(value: number): string
	return string.format(if value < 10 then "%.1f ms" else "%.0f ms", value)
end

local function freezing(server: Side, client: Side): Finding?
	local side: Side? = nil
	for _, each in { server, client } do
		-- One alone may be Studio's doing.
		if each.freezes.count > 1 and (not side or each.freezes.totalMs > side.freezes.totalMs) then side = each end
	end
	if not side then return nil end
	local culprits: { Culprit } = {}
	-- A solo test's server and client wait for each other, so either's scripts may be what both waited for.
	for _, each in { server, client } do
		for _, culprit in each.scripts do
			table.insert(culprits, { name = culprit.name, amount = "", weight = culprit.weight })
		end
	end
	culprits = Verdict.Worst(culprits)
	local explainedMs = 0
	for _, culprit in culprits do
		explainedMs += culprit.weight
	end
	if explainedMs < side.freezes.totalMs / 2 then culprits = { { name = "not a script's work", amount = "", weight = 1 } } end
	return {
		share = side.freezes.worstMs / FREEZE_MS,
		name = "freezes",
		amount = `{side.freezes.count} times, up to {ms(side.freezes.worstMs)}`,
		limit = ms(FREEZE_MS),
		culprits = culprits,
	}
end

local function sendsUndrawn(server: Side, client: Side): number
	if client.sendsUndrawn then return client.sendsUndrawn end
	-- What arrives as often as the client draws is sent for each picture.
	local isPerPicture = client.draws > 0 and math.abs(server.heardPace / client.draws - 1) < 0.1
	return if isPerPicture then client.undrawn else 1
end

local function findings(server: Side, client: Side): { Finding }
	local all: { Finding } = {}
	local function add(name: string, value: number, limit: number, amount: string, limitText: string, culprits: { Culprit })
		table.insert(all, { share = value / limit, name = name, amount = amount, limit = limitText, culprits = Verdict.Worst(culprits) })
	end
	for name, side in { server = server, client = client } do
		add(`{name} scripts`, side.scriptMs, SCRIPT_MS, `{ms(side.scriptMs)} a frame`, ms(SCRIPT_MS), side.scripts)
	end
	local isServers = server.physicsMs >= client.physicsMs
	local simulating = if isServers then server else client
	add("physics", simulating.physicsMs, Verdict.PHYSICS_MS, `{ms(simulating.physicsMs)} a frame on the {if isServers then "server" else "client"}`,
		ms(Verdict.PHYSICS_MS), simulating.movers)
	local freezes = freezing(server, client)
	if freezes then
		for _, scripts in all do
			local isSame = scripts.share >= 1 and #scripts.culprits > 0 and scripts.culprits[1].name == freezes.culprits[1].name
			if not isSame then continue end
			scripts.amount ..= `, freezing {freezes.amount}`
			freezes = nil
			break
		end
	end
	if freezes then table.insert(all, freezes) end

	add("network to each player", client.received, NETWORK_KB, `{Verdict.Count(client.received)} KB/s`, `{NETWORK_KB}`,
		Verdict.Worst(server.changes, client.heard))
	-- Not what the client counts as sent, half of which can be its receipts for what it got.
	local timesMore = sendsUndrawn(server, client)
	local sent = server.heardKb * timesMore + client.physicsSent
	add("network from each player", sent, NETWORK_KB, `about {Verdict.Count(sent)} KB/s{if timesMore > 1.2 then " at 60 draws a second" else ""}`, `{NETWORK_KB}`, server.heard)

	if client.draws > 0 then
		add("drawing", Verdict.Drawn(client.triangles, client.drawCalls), 1,
			`{Verdict.Count(client.triangles)} triangles in {Verdict.Count(client.drawCalls)} draw calls`,
			`{Verdict.Count(TRIANGLES)} in {DRAW_CALLS}, for phones`, client.drawers)
		add("interface", client.interfaceCalls, Verdict.INTERFACE_CALLS, `{Verdict.Count(client.interfaceCalls)} draw calls`,
			`{Verdict.INTERFACE_CALLS}, for phones`, client.interfaces)
	end
	table.sort(all, function(a, b)
		if a.share ~= b.share then return a.share > b.share end
		return a.name < b.name
	end)
	return all
end

local function named(culprits: { Culprit }): string
	local parts: { string } = {}
	for _, culprit in culprits do
		table.insert(parts, if culprit.amount == "" then culprit.name else `{culprit.name} {culprit.amount}`)
	end
	return table.concat(parts, "; ")
end

function Verdict.Describe(server: Side, client: Side): string
	local bad: { string }, fine: { string } = {}, {}
	local least = 0
	local isMovingBlamed = false
	for _, finding in findings(server, client) do
		if finding.share < 1 then
			if finding.share >= NOTABLE then table.insert(fine, string.format("%s %.0f%%", finding.name, finding.share * 100)) else least += 1 end
			continue
		end
		local names = named(finding.culprits)
		isMovingBlamed = isMovingBlamed or string.find(names, " moved ", 1, true) ~= nil
		table.insert(bad, `{#bad + 1}. {finding.name} {finding.amount} (healthy: under {finding.limit}){if names ~= "" then `: {names}` else ""}`)
	end
	local seen: { [string]: boolean } = {}
	local growing: { string } = {}
	for _, side in { server, client } do
		for _, row in side.growing do
			-- In a solo test each side lists the scripts of both.
			local path = string.match(row, "^[^:]+") or row
			if not seen[path] and #growing < MOST_GROWING then table.insert(growing, row) end
			seen[path] = true
		end
	end
	if #growing > 0 then table.insert(bad, `{#bad + 1}. memory keeps growing: {table.concat(growing, "; ")}`) end

	local lines = { string.format(if #bad > 0 then "laggy, worst first (%gs):" else "no cause of lag found in %gs", server.seconds) }
	table.move(bad, 1, #bad, 2, lines)
	if not isMovingBlamed and #server.jerky > 0 then
		table.insert(lines, `may look jerky, as the server moves it: {named(Verdict.Worst(server.jerky))}`)
	end
	if least > 0 then table.insert(fine, `{least} more under {NOTABLE * 100}%`) end
	table.insert(lines, `fine, by share of the healthy limit: {table.concat(fine, ", ")}`)
	if #bad == 0 then table.insert(lines, "for lag in one situation, run this while it happens") end
	if client.draws == 0 then table.insert(lines, "drawing and interface not measured: Studio isn't drawing, as when it's minimized") end
	for _, side in { server, client } do
		table.move(side.notes, 1, #side.notes, #lines + 1, lines)
	end
	return table.concat(lines, "\n")
end

return Verdict
