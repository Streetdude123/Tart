--!strict
--!native
--!optimize 2

-- Luau source as tokens, with every bracket paired up. Interpolated strings are read as the code they
-- hold, so a backtick or a quote inside one can't shift everything after it.

local LuauLexer = {}

export type Token = {
	-- An interpolated string with holes is one "string" token per piece of text.
	kind: "name" | "keyword" | "number" | "string" | "op",
	text: string,
	-- Byte range, inclusive.
	start: number,
	stop: number,
	line: number,
	lastLine: number,
}

export type Lexed = {
	tokens: { Token },
	-- Index of the bracket that closes or opens this one.
	pair: { [number]: number },
}

local KEYWORDS: { [string]: boolean } = {}
for word in string.gmatch("and break do else elseif end false for function if in local nil not or repeat return then true until while", "%a+") do
	KEYWORDS[word] = true
end

-- Longest first. `>>` stays two tokens, because it also closes nested generics.
local OPS: { string } = { "...", "..=", "//=", "..", "==", "~=", "<=", ">=", "->", "::", "+=", "-=", "*=", "/=", "%=", "^=", "//" }
local CLOSES: { [string]: string } = { [")"] = "(", ["]"] = "[", ["}"] = "{" }
local HOLE = "`{"

local function longBracket(source: string, at: number): (number?, boolean)
	local _, opened, equals = string.find(source, "^%[(=*)%[", at)
	if not opened then return nil, true end
	local _, closed = string.find(source, `]{equals}]`, (opened :: number) + 1, true)
	return closed or #source, closed ~= nil
end

-- Returns why not when the source can't be read to the end. `limit` stops after that many tokens.
function LuauLexer.Lex(source: string, limit: number?): (Lexed?, string?)
	local tokens: { Token } = {}
	local pair: { [number]: number } = {}
	local open: { { index: number, kind: string } } = {}
	local at: number, line: number, length: number = 1, 1, #source
	local most: number = limit or math.huge

	local function push(kind: any, stop: number, spansLines: boolean?)
		local text: string = string.sub(source, at, stop)
		local first: number = line
		if spansLines then
			local _, count: number = string.gsub(text, "\n", "")
			line += count
		end
		table.insert(tokens, { kind = kind, text = text, start = at, stop = stop, line = first, lastLine = line })
		at = stop + 1
	end

	-- From an opening quote, or from the `}` that ends a hole.
	local function quoted(quote: number): string?
		local index: number = at + 1
		while index <= length do
			local byte: number = string.byte(source, index)
			if byte == 92 then
				-- `\u{...}` would otherwise look like a hole.
				local _, escaped = string.find(source, "^\\u{%x*}", index)
				index = if escaped then escaped + 1 else index + 2
				continue
			end
			if byte == quote then
				push("string", index, true)
				return nil
			end
			if byte == 123 and quote == 96 then
				push("string", index, true)
				table.insert(open, { index = #tokens, kind = HOLE })
				return nil
			end
			index += 1
		end
		return `the string on line {line} never ends`
	end

	local _, shebang = string.find(source, "^#![^\n]*")
	if shebang then at = shebang + 1 end

	while at <= length and #tokens < most do
		local byte: number = string.byte(source, at)
		if byte == 10 then
			line += 1
			at += 1
			continue
		end
		if byte == 32 or byte >= 9 and byte <= 13 then
			at += 1
			continue
		end

		if byte == 45 and string.byte(source, at + 1) == 45 then
			local stop, closed = longBracket(source, at + 2)
			if not closed then return nil, `the comment on line {line} never ends` end
			if not stop then stop = (string.find(source, "\n", at, true) or length + 1) - 1 end
			local _, count: number = string.gsub(string.sub(source, at, stop :: number), "\n", "")
			line += count
			at = (stop :: number) + 1
			continue
		end

		if byte == 34 or byte == 39 or byte == 96 then
			local problem = quoted(byte)
			if problem then return nil, problem end
			continue
		end
		if byte == 91 then
			local stop, closed = longBracket(source, at)
			if not closed then return nil, `the string on line {line} never ends` end
			if stop then
				push("string", stop, true)
				continue
			end
		end

		local _, word = string.find(source, "^[%a_][%w_]*", at)
		if word then
			push(if KEYWORDS[string.sub(source, at, word)] then "keyword" else "name", word)
			continue
		end
		if string.find(source, "^%.?%d", at) then
			local _, stop = string.find(source, "^0[xXbB][%x_]*", at)
			if not stop then _, stop = string.find(source, "^[%d_]*%.?[%d_]*", at) end
			local _, exponent = string.find(source, "^[eE][%+%-]?[%d_]+", (stop :: number) + 1)
			push("number", exponent or stop :: number)
			continue
		end

		local text: string = string.sub(source, at, at)
		if string.find(source, "^[%.=/:>]", at + 1) then
			for _, op: string in OPS do
				if string.sub(source, at, at + #op - 1) == op then
					text = op
					break
				end
			end
		end
		if not string.find(text, "^[%p]") then return nil, `line {line} has a character that isn't Luau` end

		local top = open[#open]
		if text == "}" and top and top.kind == HOLE then
			table.remove(open)
			local problem = quoted(96)
			if problem then return nil, problem end
			continue
		end
		push("op", at + #text - 1)
		if text == "(" or text == "[" or text == "{" then
			table.insert(open, { index = #tokens, kind = text :: string })
		elseif CLOSES[text] then
			if not top or top.kind ~= CLOSES[text] then return nil, `the {text} on line {line} closes nothing` end
			table.remove(open)
			pair[top.index] = #tokens
			pair[#tokens] = top.index
		end
	end
	if #open > 0 and #tokens < most then return nil, `the bracket on line {tokens[open[#open].index].line} never closes` end
	return { tokens = tokens, pair = pair }, nil
end

return LuauLexer
