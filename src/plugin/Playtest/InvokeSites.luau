--!strict

-- Finds where a script sets OnServerInvoke or OnClientInvoke. The callback can't be read back or listened
-- to, so the assignment is the only chance to get at a handler, whatever does the intercepting.
--
-- A place this can't read for certain is named instead of guessed at.

local LuauLexer = require(script.Parent.Parent.Lib.LuauLexer)

type Token = LuauLexer.Token

export type Site = {
	-- OnServerInvoke or OnClientInvoke, and the line that names it.
	callback: string,
	line: number,
	-- `function X.OnServerInvoke(` rather than an assignment.
	declared: boolean,
	-- What it's set on: its text without comments when declared, and its byte range.
	target: string,
	start: number,
	stop: number,
	-- Byte where the whole statement starts, attributes included.
	statement: number,
}

export type Skipped = { line: number, reason: string }

-- `codeStart` is the byte after the first comments: `--!native` and the like only count above any code.
export type Found = { sites: { Site }, skipped: { Skipped }, codeStart: number }

local InvokeSites = {}

local CALLBACKS: { [string]: boolean } = { OnServerInvoke = true, OnClientInvoke = true }

-- Keywords a statement can come right after. A `return` or a `local` in front means it isn't one.
local BEFORE_STATEMENT: { [string]: boolean } = {
	["then"] = true,
	["do"] = true,
	["else"] = true,
	["repeat"] = true,
	["end"] = true,
	["break"] = true,
	["nil"] = true,
	["true"] = true,
	["false"] = true,
	[";"] = true,
	[")"] = true,
	["]"] = true,
	["}"] = true,
	["..."] = true,
	["?"] = true,
	[">"] = true,
}

function InvokeSites.Mentions(source: string): boolean
	for name in CALLBACKS do
		if string.find(source, name, 1, true) then return true end
	end
	return false
end

local function stringValue(token: Token): string?
	if token.kind ~= "string" then return nil end
	return string.match(token.text, `^["'](.*)["']$`) or string.match(token.text, "^%[=*%[(.*)%]=*%]$")
end

function InvokeSites.Find(source: string): Found
	local result: Found = { sites = {}, skipped = {}, codeStart = 1 }
	local function skip(line: number, reason: string)
		table.insert(result.skipped, { line = line, reason = reason })
	end

	local lexed, unreadable = LuauLexer.Lex(source)
	if not lexed then
		skip(1, unreadable :: string)
		return result
	end
	local tokens: { Token }, pair = lexed.tokens, lexed.pair
	result.codeStart = if tokens[1] then tokens[1].start else #source + 1

	local function text(index: number): string?
		local token = tokens[index]
		return if token then token.text else nil
	end

	local function endsValue(index: number): boolean
		local token = tokens[index]
		return token ~= nil and (token.kind == "name" or token.kind == "string" and not string.find(token.text, "`", 1, true) or token.text == ")" or token.text == "]" or token.text == "}")
	end

	-- The first token of the prefix expression that ends at `index`, or nil when that isn't certain.
	local function prefixStart(index: number): number?
		while tokens[index] do
			local token = tokens[index]
			local before = text(index - 1)
			if token.kind == "name" then
				if before ~= "." and before ~= ":" then return index end
				index -= 2
			elseif token.text == ")" then
				local opened = pair[index]
				local previous = opened - 1
				-- `f<<T>>(x)` and `type A = B<T> (x)` look the same from here.
				if text(previous) == ">" then return nil end
				-- Luau refuses a call whose bracket starts a new line, so there it starts a statement.
				if not endsValue(previous) or tokens[previous].lastLine ~= tokens[opened].line then return opened end
				index = previous
			elseif token.text == "]" then
				index = pair[index] - 1
			elseif token.text == "}" or token.kind == "string" then
				-- `f"x"` and `f{ ... }` are calls; a bare string or table can't be indexed.
				index = (pair[index] or index) - 1
				if not endsValue(index) then return nil end
			else
				return nil
			end
		end
		return nil
	end

	local function startsStatement(index: number): boolean
		local previous = tokens[index - 1]
		return previous == nil
			or previous.kind == "name"
			or previous.kind == "number"
			or previous.kind == "string"
			or BEFORE_STATEMENT[previous.text] == true
	end

	-- From the comma after one target, whether the list goes on to an `=`.
	local function listIsAssigned(index: number): boolean
		while text(index) == "," do
			index += 1
			if text(index) == "(" then
				index = pair[index] + 1
			elseif tokens[index] and tokens[index].kind == "name" then
				index += 1
			else
				return false
			end
			while tokens[index] do
				local current = tokens[index]
				if current.text == "." or current.text == ":" then
					index += 2
				elseif current.text == "(" or current.text == "[" or current.text == "{" then
					index = pair[index] + 1
				elseif current.kind == "string" then
					index = (pair[index] or index) + 1
				else
					break
				end
			end
		end
		return text(index) == "="
	end

	-- `last` is the token before the `.` or `[`, `after` the one past the callback's name.
	local function assignment(name: string, last: number, after: number, line: number)
		if text(after) ~= "=" and not (text(after) == "," and listIsAssigned(after)) then return end
		local first = prefixStart(last)
		local listStart = first
		while listStart and text(listStart - 1) == "," do
			listStart = prefixStart(listStart - 2)
		end
		if not first or not listStart or not startsStatement(listStart) then
			skip(line, `can't tell what {name} is set on`)
			return
		end
		table.insert(result.sites, {
			callback = name,
			line = line,
			declared = false,
			start = tokens[first].start,
			stop = tokens[last].stop,
			statement = tokens[listStart].start,
			target = string.sub(source, tokens[first].start, tokens[last].stop),
		})
	end

	-- `function X.OnServerInvoke(`.
	local function declaration(name: string, last: number, line: number): boolean
		local first = last
		while tokens[first].kind == "name" and text(first - 1) == "." do
			first -= 2
		end
		local keyword = first - 1
		if text(keyword) ~= "function" or tokens[first].kind ~= "name" then return false end

		local start = keyword
		while true do
			if tokens[start - 1] and tokens[start - 1].kind == "name" and text(start - 2) == "@" then
				start -= 2
			elseif text(start - 1) == "]" and text(pair[start - 1] - 1) == "@" then
				start = pair[start - 1] - 1
			else
				break
			end
		end
		local target: string = ""
		for index = first, last do
			target ..= tokens[index].text
		end
		table.insert(result.sites, {
			callback = name,
			line = line,
			declared = true,
			start = tokens[first].start,
			stop = tokens[last].stop,
			statement = tokens[start].start,
			target = target,
		})
		return true
	end

	for index, token in tokens do
		local before = text(index - 1)
		local after = text(index + 1)
		if token.kind == "name" and CALLBACKS[token.text] then
			if before == "." or before == ":" then
				if (after == "(" or after == "<") and declaration(token.text, index - 2, token.line) then continue end
				if before == "." then assignment(token.text, index - 2, index + 1, token.line) end
			elseif after == "=" and (before == "{" or before == "," or before == ";") then
				skip(token.line, `{token.text} is a table field, set by other code`)
			end
			continue
		end
		local value = stringValue(token)
		if value and CALLBACKS[value] then
			if before == "[" and after == "]" and endsValue(index - 2) then
				assignment(value, index - 2, index + 2, token.line)
			else
				skip(token.line, `"{value}" is a string, so what it sets isn't known`)
			end
		end
	end
	return result
end

return InvokeSites
