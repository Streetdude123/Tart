--!strict

-- Decides which lines of a script need a logpoint to see its RemoteFunction calls, and what each one runs.
--
-- What the debugger can and can't do sets the rules, all measured in Studio 0.751:
--   * A line has one breakpoint, which fires at the first thing the line runs. So a statement only counts
--     when it starts its line and no other function starts there.
--   * In a loop it fires once, without the loop's variables.
--   * A variable reads as nil after its last use, so only one that's used later is trusted to be nil.
--   * An inline function can't be reached, only its parameters. So its result is seen only at a `return`
--     that can be worked out twice without doing anything twice.

local InvokeHook = require(script.Parent.InvokeHook)
local InvokeSites = require(script.Parent.InvokeSites)
local LuauLexer = require(script.Parent.Parent.Lib.LuauLexer)
local LuauScan = require(script.Parent.Parent.Lib.LuauScan)

export type Point = { line: number, message: string }

export type Plan = {
	points: { Point },
	-- Places that set a callback, by which side answers.
	onServer: number,
	onClient: number,
	-- One per place that isn't watched: "path:line: why".
	notWatched: { string },
}

local InvokePoints = {}

local CONSTANTS: { [string]: boolean } = { ["nil"] = true, ["true"] = true, ["false"] = true }
-- Looking something up again is harmless; waiting for it again isn't, so that becomes a look.
local LOOKUPS: { [string]: string } = { FindFirstChild = "FindFirstChild", GetService = "GetService", WaitForChild = "FindFirstChild" }
local AFTER_RETURN: { [string]: boolean } = { ["end"] = true, ["else"] = true, ["elseif"] = true, ["until"] = true, [";"] = true }
local MAX_LABEL = 60
local HUB = InvokeHook.LOCAL

local nextId = 0

InvokePoints.Mentions = InvokeSites.Mentions

function InvokePoints.Plan(source: string, path: string): Plan
	local plan: Plan = { points = {}, onServer = 0, onClient = 0, notWatched = {} }
	local function leave(line: number, why: string)
		table.insert(plan.notWatched, `{path}:{line}: {why}`)
	end

	local found = InvokeSites.Find(source)
	for _, skipped in found.skipped do
		leave(skipped.line, skipped.reason)
	end
	if #found.sites == 0 then return plan end

	local tokens: { LuauLexer.Token }, pair = found.tokens, found.pair
	local scan = LuauScan.Blocks(tokens :: any)
	for _, block in scan.blocks do
		if not block.close then
			leave(tokens[block.open].line, "can't tell where this block ends")
			return plan
		end
	end

	local function text(index: number): string?
		return if tokens[index] then tokens[index].text else nil
	end
	local function isName(index: number): boolean
		return tokens[index] ~= nil and tokens[index].kind == "name"
	end
	local function isConstant(index: number): boolean
		local token = tokens[index]
		return token ~= nil
			and (token.kind == "number" or token.kind == "string" and not string.find(token.text, "[`{}]") or CONSTANTS[token.text] == true)
	end
	local function startsLine(index: number): boolean
		-- A `;` that ends the line above isn't code.
		if text(index - 1) == ";" then index -= 1 end
		return index == 1 or tokens[index - 1].lastLine < tokens[index].line
	end
	local function endsLine(index: number): boolean
		return tokens[index + 1] == nil or tokens[index + 1].line > tokens[index].lastLine
	end

	local functionOn: { [number]: boolean } = {}
	for _, token in tokens do
		if token.text == "function" and token.kind == "keyword" then functionOn[token.line] = true end
	end

	local function inLoop(index: number): boolean
		local at = scan.blockOf[index]
		while at do
			local block = scan.blocks[at]
			if block.kind == "function" then return false end
			if block.kind == "loop" or block.kind == "repeat" then return true end
			at = block.parent
		end
		return false
	end

	-- Every variable the script declares, where, and the block that ends its life.
	local declared: { { name: string, at: number, block: number? } } = {}
	local parameters: { [number]: { string } } = {}
	local vararg: { [number]: boolean } = {}
	local function listed(from: number, stop: number, block: number?): { string }
		local names: { string } = {}
		local index, depth, fresh = from, 0, true
		while index < stop do
			local current = text(index)
			if pair[index] and pair[index] > index then
				index = pair[index]
			elseif current == "<" then
				depth += 1
			elseif current == ">" then
				depth -= 1
			elseif current == "," and depth == 0 then
				fresh = true
				index += 1
				continue
			elseif fresh and isName(index) then
				table.insert(names, current :: string)
				table.insert(declared, { name = current :: string, at = index, block = block })
			end
			fresh = false
			index += 1
		end
		return names
	end
	for at, block in scan.blocks do
		if block.kind ~= "function" then continue end
		local open = block.open + 1
		local isMethod = false
		while text(open) ~= "(" do
			if text(open) == ":" then isMethod = true end
			open += 1
		end
		local names = listed(open + 1, pair[open], at)
		if isMethod then table.insert(names, 1, "self") end
		parameters[at] = names
		for index = open + 1, pair[open] - 1 do
			if text(index) == "..." and (text(index - 1) == "," or index == open + 1) then vararg[at] = true end
		end
	end
	for index, token in tokens do
		if token.kind ~= "keyword" then continue end
		if token.text == "local" and text(index + 1) == "function" then
			table.insert(declared, { name = text(index + 2) or "", at = index, block = scan.blockOf[index] })
		elseif token.text == "local" or token.text == "for" then
			local stop = index + 1
			while isName(stop) do
				stop += 1
				-- A type runs up to the `=`, the `in` or the end of its line, which is all that matters here.
				if text(stop) == ":" then
					while tokens[stop] and text(stop) ~= "=" and text(stop) ~= "in" and text(stop) ~= "," and tokens[stop].line == token.line do
						stop = (if pair[stop] and pair[stop] > stop then pair[stop] else stop) + 1
					end
				end
				if text(stop) ~= "," then break end
				stop += 1
			end
			listed(index + 1, stop, scan.blockOf[index])
		end
	end

	-- A global the message needs, when the script has its own variable by that name there.
	local function shadowed(index: number): string?
		for _, variable in declared do
			if variable.at > index or not table.find(InvokeHook.GLOBALS, variable.name) then continue end
			local at: number? = scan.blockOf[index]
			while at and at ~= variable.block do
				at = scan.blocks[at].parent
			end
			if at == variable.block then return variable.name end
		end
		return nil
	end

	-- Names, fields and lookups by a constant, which can be worked out again with nothing happening twice.
	-- Returns the token after it and its text, with the hub's `g` around fields when `isGuarded`. `last` is
	-- where to stop reading.
	local function plain(index: number, isGuarded: boolean?, last: number?): (number?, string)
		local out: string
		if isName(index) then
			out = text(index) :: string
			index += 1
		elseif text(index) == "(" and not isGuarded then
			local after, inner = plain(index + 1)
			if not after or text(after) ~= "::" and after ~= pair[index] then return nil, "" end
			out = `({inner})`
			index = pair[index] + 1
		else
			return nil, ""
		end
		while true do
			if last and index > last then return index, out end
			if text(index) == "." and isName(index + 1) then
				local key = text(index + 1) :: string
				out = if isGuarded then `{HUB}.g({out},"{key}")` else `{out}.{key}`
				index += 2
			elseif text(index) == "[" and isConstant(index + 1) and text(index + 2) == "]" then
				out = if isGuarded then `{HUB}.g({out},{text(index + 1)})` else `{out}[ {text(index + 1)} ]`
				index += 3
			elseif text(index) == ":" and not isGuarded and LOOKUPS[text(index + 1) or ""] and text(index + 2) == "(" and isConstant(index + 3) and text(index + 4) == ")" then
				out ..= `:{LOOKUPS[text(index + 1) :: string]}({text(index + 3)})`
				index += 5
			else
				return index, out
			end
		end
	end

	-- Whether a statement can end here: nothing that would carry the expression on.
	local function endsExpression(index: number): boolean
		local token = tokens[index]
		return token == nil or token.text == ";" or token.kind == "name" or token.kind == "keyword" and token.text ~= "and" and token.text ~= "or"
	end

	local snippets: { [number]: { string } } = {}
	local function add(line: number, snippet: string)
		snippets[line] = snippets[line] or {}
		table.insert(snippets[line], snippet)
	end

	-- What each place sets, and whether its own line can say so.
	type Setting = { site: InvokeSites.Site, id: number, label: string, target: string?, reach: string? }
	local settings: { Setting } = {}
	local isOrdered = #found.skipped == 0
	for _, site in found.sites do
		nextId += 1
		local after, target = plain(site.first, false, site.last)
		local reach: string? = nil
		local own = shadowed(site.statement)
		if after ~= site.last + 1 then
			reach = "what it's set on would have to be worked out twice"
		elseif inLoop(site.statement) then
			reach = "it's set in a loop"
		elseif not startsLine(site.statement) then
			reach = "its statement doesn't start the line"
		elseif own then
			reach = `the script has its own {own}`
		end
		local label = string.gsub(string.sub(source, tokens[site.first].start, tokens[site.last].stop), "%s+", " ")
		if #label > MAX_LABEL then label = `{string.sub(label, 1, MAX_LABEL)}…` end
		if reach then isOrdered = false end
		table.insert(settings, {
			site = site,
			id = nextId,
			label = `{label} at {path}:{site.line}`,
			target = if reach then nil else target,
			reach = reach,
		})
	end

	local function returnValues(index: number): (string?, string, number)
		local values: { string } = {}
		local seen = ""
		index += 1
		while tokens[index] and not AFTER_RETURN[text(index) :: string] do
			if #values > 0 then
				if text(index) ~= "," then return nil, "", index end
				index += 1
			end
			if isConstant(index) then
				table.insert(values, text(index) :: string)
				seen ..= "!"
				index += 1
			else
				local after, value = plain(index, true)
				if not after then return nil, "", index end
				table.insert(values, value)
				seen ..= "?"
				index = after
			end
		end
		return table.concat(values, ","), seen, index
	end

	local function watchInline(setting: Setting, at: number): string?
		local block = scan.blocks[at]
		local body, close = block.body :: number, block.close :: number

		-- The compiler may drop a constant's line altogether, so the first line that must run is wanted.
		local first = body
		while text(first) == "local" and isName(first + 1) do
			local last = first + 1
			if text(last + 1) == ":" and isName(last + 2) then last += 2 end
			if text(last + 1) == "=" and isConstant(last + 2) then last += 2 end
			if not endsLine(last) or text(last + 1) == "=" or text(last + 1) == "," then break end
			first = last + 1
		end
		if first >= close then return "it has nothing to stop at" end
		local line = tokens[first].line
		if not startsLine(first) or line == tokens[close].line and tokens[close].line == tokens[block.open].line then
			return "it's written on one line"
		end
		if functionOn[line] then return "its first line also starts another function" end
		if text(first) == "while" or text(first) == "repeat" or text(first) == "do" then return `it starts with a {text(first)}` end
		local own = shadowed(first)
		if own then return `the script has its own {own}` end

		local names = parameters[at]
		local seen = ""
		for _, name in names do
			local uses, again = 0, false
			for index = first, close do
				if text(index) ~= name or not isName(index) then continue end
				local before, following = text(index - 1), text(index + 1)
				local isKey = following == "=" and (before == "{" or before == "," or before == ";")
				if before ~= "." and before ~= ":" and not isKey then uses += 1 end
			end
			for _, variable in declared do
				if variable.name == name and variable.at > first and variable.at < close then again = true end
			end
			seen ..= if uses > 0 and not again then "!" else "?"
		end
		if vararg[at] then seen ..= "+" end

		type Exit = { index: number, values: string?, seen: string, line: number }
		local exits: { Exit } = {}
		local isPlain, unclear = false, 0
		local count = 0
		for index = body, close do
			if text(index) ~= "return" or tokens[index].kind ~= "keyword" or LuauScan.Enclosing(scan, index, "function") ~= block then continue end
			count += 1
			local exitLine = tokens[index].line
			local values, valuesSeen, after = returnValues(index)
			if not values or after > index + 1 and tokens[after - 1].lastLine > exitLine or shadowed(index) then
				values = nil
				unclear = exitLine
			else
				isPlain = true
			end
			if not startsLine(index) or functionOn[exitLine] or inLoop(index) then
				unclear = exitLine
			else
				table.insert(exits, { index = index, values = values, seen = valuesSeen, line = exitLine })
			end
		end
		local hasPlain = false
		for _, exit in exits do
			if exit.values then hasPlain = true end
		end
		local why = if count == 0
			then "result: none, it has no return"
			elseif not isPlain then `result not visible: line {unclear} returns more than names and constants`
			elseif not hasPlain then `result not visible: the debugger can't stop at line {unclear} alone`
			else "no return seen: it's still running, it failed, or it left another way"

		local callback = setting.site.callback
		add(line, string.format("%s.b(%d,%q,%q,%q,%s,%q%s)", HUB, setting.id, callback, setting.label, why, tostring(hasPlain), seen,
			if #names > 0 then `,{table.concat(names, ",")}` else ""))
		if not hasPlain then return nil end
		for _, exit in exits do
			if exit.values then
				add(exit.line, string.format("%s.r(%d,%q%s)", HUB, setting.id, exit.seen, if exit.values == "" then "" else `,{exit.values}`))
			else
				add(exit.line, string.format("%s.e(%d,%q)", HUB, setting.id, `result not visible: line {exit.line} returns more than names and constants`))
			end
		end
		return nil
	end

	for _, setting in settings do
		local site = setting.site
		local line = tokens[site.statement].line
		local problem: string? = nil
		local value = site.after + 1
		local isInline = site.declared or text(site.after) == "=" and text(value) == "function"
		local set = if setting.target then string.format("%s.s(%d,%q,%s,{}", HUB, setting.id, site.callback, setting.target) else nil

		if isInline then
			local open = if site.declared then site.first - 1 else value
			for at, block in scan.blocks do
				if block.open == open then problem = watchInline(setting, at) end
			end
			if set then add(line, if problem then `{set})` else `{set},true)`) end
		else
			local after, handler = nil :: number?, ""
			if text(site.after) == "=" and text(site.statement) == text(site.first) and site.statement == site.first then
				after, handler = plain(value)
			end
			if after and text(after) == "::" and isName(after + 1) then after += 2 end
			local isNil = text(value) == "nil" and endsExpression(value + 1)
			if isNil then
				-- Nothing to watch, but it must still undo a wrapper that was about to go in.
				if set then add(line, `{set})`) end
				continue
			elseif not after or not endsExpression(after) then
				problem = "its handler comes from an expression, which can't be worked out twice"
			elseif setting.reach then
				problem = setting.reach
			elseif not isOrdered then
				problem = "another place in this script sets a callback out of sight, so a wrapper could undo that"
			elseif tokens[after - 1].lastLine ~= line or not endsLine(after - 1) and text(after) ~= ";" then
				problem = "its statement doesn't have a line to itself"
			else
				add(line, string.format("%s.w(%d,%q,%q,%s,%s)", HUB, setting.id, site.callback, setting.label, setting.target :: string, handler))
			end
			if problem and set then add(line, `{set})`) end
		end
		if problem then
			leave(site.line, problem)
		elseif site.callback == "OnServerInvoke" then
			plan.onServer += 1
		else
			plan.onClient += 1
		end
	end

	for line, list in snippets do
		table.insert(plan.points, { line = line, message = InvokeHook.Message(list) })
	end
	table.sort(plan.points, function(a, b): boolean
		return a.line < b.line
	end)
	return plan
end

return InvokePoints
