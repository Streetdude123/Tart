--!strict
--!optimize 2

-- Finds the shapes that cost frame time, with the context that makes them cost it: a
-- GetDescendants is a fact, a GetDescendants inside a Heartbeat handler is a finding. Everything
-- here is a token pattern plus "which block is it in", so it's fast and it's shallow -- it hands
-- the profiler a shortlist, it doesn't replace it.

local LuauScan = require(script.Parent.LuauScan)

local Lint = {}

export type Finding = {
	line: number,
	-- high | medium | low
	severity: string,
	pattern: string,
	-- What runs it: "Heartbeat", "Heartbeat > step" for a function the handler calls, "loop", "function" or "top".
	context: string,
	detail: string,
}

-- frame | event | loop | function | top, and the finding's `context`.
type Context = { kind: string, label: string }

local PER_FRAME = {
	Heartbeat = true,
	RenderStepped = true,
	Stepped = true,
	PreRender = true,
	PreSimulation = true,
	PostSimulation = true,
	PreAnimation = true,
	BindToRenderStep = true,
}
local HOT_EVENT = { Touched = true, TouchEnded = true, Changed = true, GetPropertyChangedSignal = true }

local TREE_WALKS =
	{ GetDescendants = true, GetChildren = true, FindFirstChildWhichIsA = true, FindFirstChildOfClass = true }
local ALLOCATORS = { Clone = true }
local PHYSICS_QUERIES = {
	Raycast = true,
	Blockcast = true,
	Spherecast = true,
	Shapecast = true,
	GetPartBoundsInBox = true,
	GetPartBoundsInRadius = true,
	GetPartsInPart = true,
}
local LEGACY = { wait = "wait", spawn = "spawn", delay = "delay" }

-- The dotted name starting at token `index` ("step", "self.Step"), and the token after it.
local function readName(tokens: { LuauScan.Token }, index: number): (string, number)
	local name = tokens[index].text
	local at = index + 1
	while tokens[at] and (tokens[at].text == "." or tokens[at].text == ":") and tokens[at + 1] and tokens[at + 1].kind == "name" do
		name ..= `.{tokens[at + 1].text}`
		at += 2
	end
	return name, at
end

-- Every function this script gives a name to, by each way the script can call it. A name given twice is left out,
-- since a call to it could mean either. Also returns what those names start with.
local function namedFunctions(scan: LuauScan.Scan): ({ [string]: number }, { [string]: boolean })
	local tokens = scan.tokens
	local named: { [string]: number } = {}
	local heads: { [string]: boolean } = {}
	local function add(name: string, at: number)
		named[name] = if named[name] then 0 else at
		heads[string.match(name, "^[^%.]+") :: string] = true
	end
	for at, block in scan.blocks do
		if block.kind ~= "function" then continue end
		local name: string = string.gsub(string.gsub(block.name or "", "^local ", ""), ":", ".")
		if name == "" and tokens[block.open - 1] and tokens[block.open - 1].text == "=" then
			local first = block.open - 2
			while first > 2 and tokens[first - 1].text == "." do
				first -= 2
			end
			if tokens[first] and tokens[first].kind == "name" then name = (readName(tokens, first)) end
		end
		if name == "" then continue end
		add(name, at)
		local method = string.match(name, "^[^%.]+%.([^%.]+)$")
		if method then add(`self.{method}`, at) end
	end
	return named, heads
end

-- What runs each block often: signals its handlers are connected to, and the functions those call in turn.
local function findHot(scan: LuauScan.Scan): { [number]: Context }
	local tokens = scan.tokens
	local hot: { [number]: Context } = {}
	local hasSignal = false
	for _, token in tokens do
		hasSignal = hasSignal or PER_FRAME[token.text] or HOT_EVENT[token.text] or false
	end
	if not hasSignal then return hot end
	local named, heads = namedFunctions(scan)
	local calls: { { at: number, name: string, target: number } } = {}

	local function heat(at: number, signal: string?, name: string?)
		local kind = if not signal then nil elseif PER_FRAME[signal] then "frame" elseif HOT_EVENT[signal] then "event" else nil
		if kind and not hot[at] then hot[at] = { kind = kind, label = if name then `{signal} > {name}` else signal :: string } end
	end

	for at, block in scan.blocks do
		if block.connect and tokens[block.open - 2].text ~= "Once" then heat(at, block.connect) end
	end
	for index, token in tokens do
		if token.kind ~= "name" or not heads[token.text] then continue end
		local previous = tokens[index - 1]
		if previous and (previous.text == "." or previous.text == ":" or previous.text == "function") then continue end
		local name, after = readName(tokens, index)
		local target = named[name]
		if not target or target == 0 or not tokens[after] then continue end
		if tokens[after].text == "(" then
			table.insert(calls, { at = index, name = name, target = target })
		elseif tokens[after].text == ")" then
			local signal = LuauScan.ConnectedTo(tokens, index)
			if signal and not (previous and previous.text == "(" and tokens[index - 2].text == "Once") then
				heat(target, signal, name)
			end
		end
	end

	local spread = next(hot) ~= nil
	while spread do
		spread = false
		for _, call in calls do
			if hot[call.target] then continue end
			local at = scan.blockOf[call.at]
			while at and not hot[at] do
				at = scan.blocks[at].parent
			end
			if at then
				hot[call.target] = { kind = hot[at].kind, label = `{hot[at].label} > {call.name}` }
				spread = true
			end
		end
	end
	return hot
end

-- What the blocks around one say about how often its code runs. Whatever is hot beats a loop.
local function contextOf(scan: LuauScan.Scan, hot: { [number]: Context }, from: number?): Context
	local at = from
	local sawLoop, sawFunction = false, false
	while at do
		if hot[at] then return hot[at] end
		local block = scan.blocks[at]
		if block.kind == "loop" or block.kind == "repeat" then
			sawLoop = true
		elseif block.kind == "function" then
			if sawLoop then break end
			-- Keep walking: an anonymous function inside a Heartbeat handler still counts.
			sawFunction = true
		end
		at = block.parent
	end
	local kind = if sawLoop then "loop" elseif sawFunction then "function" else "top"
	return { kind = kind, label = kind }
end

local function inFunction(scan: LuauScan.Scan, index: number): boolean
	return LuauScan.Enclosing(scan, index, "function") ~= nil
end

-- Depth of a `game.A.B.C` / `workspace.A.B.C` chain starting at token `index`.
local function pathDepth(tokens: { LuauScan.Token }, index: number): number
	local depth = 0
	local at = index + 1
	while tokens[at] and tokens[at].text == "." and tokens[at + 1] and tokens[at + 1].kind == "name" do
		depth += 1
		at += 2
	end
	return depth
end

local function literalArgs(tokens: { LuauScan.Token }, paren: number): boolean
	local at = paren + 1
	while tokens[at] and tokens[at].text ~= ")" do
		local token = tokens[at]
		if not (token.kind == "number" or token.text == "," or token.text == "-") then
			return false
		end
		at += 1
	end
	return tokens[at] ~= nil
end

-- Returns why not when the source can't be read.
function Lint.Script(source: string): ({ Finding }?, string?)
	local scan, why = LuauScan.Scan(source)
	if not scan then return nil, why end
	local tokens = scan.tokens
	local findings: { Finding } = {}
	local hot = findHot(scan)
	local contexts: { [number]: Context } = {}

	local function around(index: number): Context
		local block = scan.blockOf[index]
		local known = contexts[block or 0]
		if known then return known end
		local context = contextOf(scan, hot, block)
		contexts[block or 0] = context
		return context
	end

	local function add(index: number, severity: string, pattern: string, detail: string)
		table.insert(findings, {
			line = tokens[index].line,
			severity = severity,
			pattern = pattern,
			context = around(index).label,
			detail = detail,
		})
	end

	-- One expression joins all its pieces at once, however many it has.
	local lastJoin = 0
	local function addJoin(index: number)
		local isSameLine = lastJoin == tokens[index].line
		lastJoin = tokens[index].line
		local kind = around(index).kind
		if isSameLine or kind == "function" or kind == "top" then return end
		add(index, if kind == "loop" then "low" else "medium", "allocation", "builds a string")
	end

	-- Severity for a thing that's bad in proportion to how often it runs.
	local function rate(index: number, whenHot: string, whenLoop: string, otherwise: string?): string?
		local kind = around(index).kind
		if kind == "frame" or kind == "event" then
			return whenHot
		end
		if kind == "loop" then
			return whenLoop
		end
		return otherwise
	end

	for index, token in tokens do
		local text = token.text
		local previous = tokens[index - 1]
		local following = tokens[index + 1]
		local method = previous and previous.text == ":"
		local call = following and following.text == "("

		if token.kind == "name" and method and call then
			if TREE_WALKS[text] then
				local severity = rate(index, "high", "high", if inFunction(scan, index) then "low" else nil)
				if severity then
					add(index, severity, "tree walk", `{text}()`)
				end
			elseif text == "FindFirstChild" then
				-- Recursive form: FindFirstChild(name, true)
				local comma = tokens[index + 3]
				local flag = tokens[index + 4]
				if comma and comma.text == "," and flag and flag.text == "true" then
					local severity = rate(index, "high", "high", "medium")
					add(index, severity :: string, "tree walk", "FindFirstChild(name, true)")
				end
			elseif ALLOCATORS[text] then
				local severity = rate(index, "high", "medium", nil)
				if severity then
					add(index, severity, "allocation", `{text}()`)
				end
			elseif PHYSICS_QUERIES[text] then
				local severity = rate(index, "medium", "medium", nil)
				if severity then
					add(index, severity, "physics query", `{text}()`)
				end
			elseif text == "FireAllClients" or text == "FireClient" or text == "FireServer" then
				local severity = rate(index, "high", "medium", nil)
				if severity then
					add(index, severity, "network", `{text}()`)
				end
			elseif text == "Create" and previous and tokens[index - 2] and tokens[index - 2].text == "TweenService" then
				local severity = rate(index, "medium", "low", nil)
				if severity then
					add(index, severity, "allocation", "TweenService:Create()")
				end
			elseif text == "GetService" then
				local severity = rate(index, "low", "low", nil)
				if severity then
					add(index, severity, "hoist", "GetService() (hoist it)")
				end
			elseif text == "Connect" or text == "ConnectParallel" then
				local severity = rate(index, "high", "medium", nil)
				if severity then
					add(index, severity, "leak", `{text}() (piles up)`)
				end
			end
		elseif token.kind == "name" and text == "new" and previous and previous.text == "." and call then
			local owner = tokens[index - 2]
			if owner and owner.text == "Instance" then
				local severity = rate(index, "high", "medium", nil)
				if severity then
					add(index, severity, "allocation", "Instance.new")
				end
			elseif
				owner
				and (
					owner.text == "Vector3"
					or owner.text == "CFrame"
					or owner.text == "Color3"
					or owner.text == "UDim2"
				)
			then
				if literalArgs(tokens, index + 1) then
					local severity = rate(index, "low", "low", nil)
					if severity then
						add(index, severity, "hoist", `constant {owner.text}.new (hoist it)`)
					end
				end
			end
		elseif
			token.kind == "name"
			and LEGACY[text]
			and call
			and not (previous and (previous.text == "." or previous.text == ":"))
		then
			add(index, "medium", "legacy scheduler", `{text}() (use task.{LEGACY[text]})`)
		elseif token.kind == "name" and text == "require" and call and inFunction(scan, index) then
			add(index, "low", "hoist", "require() in a function (hoist it)")
		elseif token.kind == "name" and (text == "game" or text == "workspace") and inFunction(scan, index) then
			local depth = pathDepth(tokens, index)
			if depth >= 3 then
				local severity = rate(index, "medium", "medium", "low")
				add(index, severity :: string, "deep path", `{depth}-step path (cache it)`)
			end
		elseif token.kind == "name" and text == "format" and previous and previous.text == "." then
			local owner = tokens[index - 2]
			if owner and owner.text == "string" and around(index).kind == "frame" then
				add(index, "low", "allocation", "string.format()")
			end
		elseif token.kind == "op" and text == ".." then
			addJoin(index)
		elseif token.kind == "string" and string.find(text, "^`.*{$") then
			addJoin(index)
		elseif token.kind == "name" and text == "pcall" and call then
			local severity = rate(index, "low", "low", nil)
			if severity then
				add(index, severity, "call overhead", "pcall() (wrap the batch)")
			end
		elseif token.kind == "keyword" and text == "while" and following and following.text == "true" then
			add(
				index,
				"medium",
				"polling loop",
				"while true (use an event)"
			)
		elseif token.kind == "name" and text == "GetPropertyChangedSignal" and call then
			local argument = tokens[index + 2]
			if
				argument
				and (argument.text == '"CFrame"' or argument.text == '"Position"' or argument.text == '"Velocity"')
			then
				add(index, "medium", "hot event", `{argument.text} changed signal (every physics step)`)
			end
		elseif token.kind == "keyword" and text == "function" and following and following.text == "(" then
			local block = scan.blocks[scan.blockOf[index + 1] :: number]
			if block and block.connect and HOT_EVENT[block.connect] and block.connect ~= "GetPropertyChangedSignal" then
				add(index, "low", "hot event", `{block.connect} handler`)
			end
		end
	end

	return findings
end

Lint.Rank = { high = 3, medium = 2, low = 1 }

return Lint
