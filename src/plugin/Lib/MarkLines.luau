--!strict
--!optimize 2

-- Picks the lines where breakpoints can count a function's calls or time a range. A breakpoint runs before its
-- line, once each time the line starts, so the line has to be one that starts exactly as often as asked.

local LuauScan = require(script.Parent.LuauScan)

export type Entry = {
	name: string,
	-- The line of the `function` keyword, which is how the script profiler names it too.
	line: number,
	-- The line to mark, and the last one it may slide to when that line compiled to nothing.
	at: number?,
	last: number?,
	-- Why there's no line to mark.
	why: string?,
	-- Luau only inlines these.
	isLocal: boolean?,
}

export type Range = {
	from: number,
	stop: number,
	-- The last line the end may slide to: a block's own `end` often compiles to nothing.
	stopLast: number,
	returnsAt: number?,
	-- The local function it's in, which Luau may have inlined. A copy has no `end` or `return` to stop at.
	inlines: string?,
	-- Where such a range ends then: the lines right after each call. Empty when some call has no such line.
	afterCalls: { number },
}

local BRANCHES = { ["if"] = true, ["for"] = true, ["while"] = true, ["repeat"] = true, ["function"] = true, ["do"] = true }
-- Their line starts again on every pass.
local REPEATS = { ["while"] = true, ["repeat"] = true }

-- What can stand before the `=` when a call is all that an assignment runs.
local ASSIGNED = { ["local"] = true, [","] = true, ["."] = true, [":"] = true }
-- Blocks whose `end` leads on to the next statement.
local SETTLES = { ["if"] = true, ["do"] = true }
local CARRIES_ON = { ["and"] = true, ["or"] = true, ["then"] = true, ["do"] = true, ["end"] = true, ["until"] = true, ["else"] = true, ["elseif"] = true }

local MarkLines = {}

local function functionAt(scan: LuauScan.Scan, index: number): LuauScan.Block?
	return LuauScan.Enclosing(scan, index, "function")
end

-- Lines holding a whole function, whose calls would hit a mark meant for the code around it.
local function crowded(scan: LuauScan.Scan): { [number]: boolean }
	local lines: { [number]: boolean } = {}
	for _, block in scan.blocks do
		if block.kind ~= "function" or not block.body then continue end
		local first = scan.tokens[block.body]
		if first and first.line == scan.tokens[block.open].line then lines[first.line] = true end
	end
	return lines
end

local function displayName(block: LuauScan.Block): string
	if block.name and block.name ~= "" then return (string.gsub(block.name, "^local ", "")) end
	return if block.connect then `({block.connect} handler)` else "(anonymous)"
end

local function localName(block: LuauScan.Block): string?
	return if block.name then string.match(block.name, "^local (.+)$") else nil
end

local function scanned(source: string): LuauScan.Scan
	local scan, why = LuauScan.Scan(source)
	if not scan then error(`its source can't be read: {why}`, 0) end
	return scan
end

function MarkLines.Functions(source: string): { Entry }
	local scan = scanned(source)
	local tokens = scan.tokens
	local full = crowded(scan)
	local entries: { Entry } = {}
	for _, block in scan.blocks do
		if block.kind ~= "function" or not block.body or not block.close then continue end
		local entry: Entry = { name = displayName(block), line = tokens[block.open].line, isLocal = localName(block) ~= nil }
		table.insert(entries, entry)
		local first = tokens[block.body]
		if first.line == tokens[block.body - 1].line or full[first.line] then
			entry.why = "it shares a line with other code"
		elseif REPEATS[first.text] then
			entry.why = "it starts with a loop"
		else
			entry.at = first.line
			local last = tokens[block.close].line
			for index = block.body, block.close - 1 do
				if not BRANCHES[tokens[index].text] then continue end
				last = tokens[index].line - (if REPEATS[tokens[index].text] then 1 else 0)
				break
			end
			entry.last = math.max(last, first.line)
		end
	end
	return entries
end

-- The lines that run next after each call to `name`, or none when a call isn't a whole statement with one after it.
local function linesAfterCalls(scan: LuauScan.Scan, name: string, definition: number, closes: { [number]: LuauScan.Block }, full: { [number]: boolean }): { number }
	local tokens = scan.tokens
	local lines: { number } = {}
	for index, token in tokens do
		if token.text ~= name or token.kind ~= "name" or index == definition then continue end
		if not tokens[index + 1] or tokens[index + 1].text ~= "(" then return {} end
		local first = index
		if tokens[index - 1].text == "=" then
			repeat
				first -= 1
			until not tokens[first - 1] or tokens[first - 1].lastLine < token.line
			for at = first, index - 2 do
				if tokens[at].kind ~= "name" and not ASSIGNED[tokens[at].text] then return {} end
			end
		end
		local depth, after = 0, index + 1
		repeat
			local text = tokens[after].text
			depth += if text == "(" then 1 elseif text == ")" then -1 else 0
			after += 1
		until depth == 0 or not tokens[after]
		if tokens[after] and tokens[after].text == ";" then after += 1 end
		while closes[after] and SETTLES[closes[after].kind] do
			after += 1
		end
		local following = tokens[after]
		local startsStatement = following and (following.kind == "name" or following.kind == "keyword" and not CARRIES_ON[following.text])
		if first > 1 and tokens[first - 1].lastLine == token.line or not startsStatement or following.line == tokens[after - 1].lastLine or full[following.line] then
			return {}
		end
		table.insert(lines, following.line)
	end
	return lines
end

-- Returns the lines that start and end the range, or why it can't be timed.
function MarkLines.Section(source: string, fromLine: number, toLine: number): (Range?, string?)
	local scan = scanned(source)
	local tokens = scan.tokens
	local first, after = nil, #tokens + 1
	for index, token in tokens do
		if not first and token.line >= fromLine then first = index end
		if token.line > toLine then
			after = index
			break
		end
	end
	if not first or first >= after then return nil, "there's no code in it" end

	for _, block in scan.blocks do
		local opens = block.open >= first and block.open < after
		local closes = block.close ~= nil and block.close >= first and block.close < after
		if opens ~= closes then
			return nil, `it starts or ends inside the {block.kind} on line {tokens[block.open].line}; cover whole statements`
		end
	end
	if not tokens[after] then return nil, "nothing runs after it to end it" end

	local owner = functionAt(scan, first)
	for _, kind in { "loop", "repeat" } do
		local loop = LuauScan.Enclosing(scan, first, kind)
		if loop and functionAt(scan, loop.open) == owner then
			local ends = if loop.close then tokens[loop.close].line else toLine
			return nil, `it's inside the loop on lines {tokens[loop.open].line}-{ends}, where a breakpoint is hit once and not on every pass; time the whole loop`
		end
	end

	local full = crowded(scan)
	for _, token in { tokens[first], tokens[after] } do
		if full[token.line] then return nil, `line {token.line} holds a whole function, so its calls would count too` end
	end
	local closes: { [number]: LuauScan.Block } = {}
	for _, block in scan.blocks do
		if block.close then closes[block.close] = block end
	end
	local settled = after
	while closes[settled] and closes[settled].kind ~= "function" and tokens[settled + 1] do
		settled += 1
	end
	local range: Range = { from = tokens[first].line, stop = tokens[after].line, stopLast = tokens[settled].line, afterCalls = {} }
	for index = first, after - 1 do
		if tokens[index].text == "return" and tokens[index].kind == "keyword" and functionAt(scan, index) == owner then
			range.returnsAt = tokens[index].line
			break
		end
	end
	range.inlines = if owner then localName(owner) else nil
	local isLast = owner and (closes[after] == owner or tokens[after].text == "return")
	if owner and range.inlines and isLast and not range.returnsAt then
		range.afterCalls = linesAfterCalls(scan, range.inlines, owner.open + 1, closes, full)
	end
	return range, nil
end

return MarkLines
