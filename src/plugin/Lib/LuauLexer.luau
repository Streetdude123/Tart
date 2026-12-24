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
local LONG_OPS: { string } = { "...", "..=", "//=", "..", "==", "~=", "<=", ">=", "->", "::", "+=", "-=", "*=", "/=", "%=", "^=", "//" }
local CLOSES: { [string]: string } = { [")"] = "(", ["]"] = "[", ["}"] = "{" }
local HOLE = "`{"
local QUOTE_STOPS: { [number]: string } = { [34] = '[\\"]', [39] = "[\\']", [96] = "[\\`{]" }

-- What a token that starts with this byte can be, so each byte is looked at once.
local BLANK, WORD, DIGIT, MARK, OTHER = 1, 2, 3, 4, 5
local STARTS: { number } = table.create(256, OTHER)
-- The operators of two bytes and more, by their first byte.
local OPS: { [number]: { string } } = {}
for byte = 0, 255 do
	local char = string.char(byte)
	if string.find(char, "^[ \t\v\f\r]") then
		STARTS[byte + 1] = BLANK
	elseif string.find(char, "^[%a_]") then
		STARTS[byte + 1] = WORD
	elseif string.find(char, "^%d") then
		STARTS[byte + 1] = DIGIT
	elseif string.find(char, "^%p") then
		STARTS[byte + 1] = MARK
	end
end
for _, op in LONG_OPS do
	local first = string.byte(op)
	OPS[first] = OPS[first] or {}
	table.insert(OPS[first], op)
end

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
	local count: number = 0

	local function push(kind: any, stop: number, spansLines: boolean?)
		local text: string = string.sub(source, at, stop)
		local first: number = line
		if spansLines then
			local _, lines: number = string.gsub(text, "\n", "")
			line += lines
		end
		count += 1
		tokens[count] = { kind = kind, text = text, start = at, stop = stop, line = first, lastLine = line }
		at = stop + 1
	end

	-- From an opening quote, or from the `}` that ends a hole.
	local function quoted(quote: number): string?
		local index: number = at + 1
		while true do
			-- Generated modules hold strings of 100 KB, so only what could end one is looked at.
			local stop = string.find(source, QUOTE_STOPS[quote], index)
			if not stop then break end
			index = stop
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
				table.insert(open, { index = count, kind = HOLE })
				return nil
			end
		end
		return `the string on line {line} never ends`
	end

	local _, shebang = string.find(source, "^#![^\n]*")
	if shebang then at = shebang + 1 end

	while at <= length and count < most do
		local byte: number = string.byte(source, at)
		if byte == 10 then
			line += 1
			at += 1
			continue
		end
		local starts: number = STARTS[byte + 1]
		if starts == BLANK then
			at += 1
			continue
		end
		if starts == WORD then
			local _, stop = string.find(source, "^[%w_]*", at + 1)
			local text: string = string.sub(source, at, stop :: number)
			count += 1
			tokens[count] = {
				kind = if KEYWORDS[text] then "keyword" else "name",
				text = text,
				start = at,
				stop = stop :: number,
				line = line,
				lastLine = line,
			}
			at = (stop :: number) + 1
			continue
		end

		if byte == 45 and string.byte(source, at + 1) == 45 then
			local stop, closed = longBracket(source, at + 2)
			if not closed then return nil, `the comment on line {line} never ends` end
			if stop then
				local _, lines: number = string.gsub(string.sub(source, at, stop), "\n", "")
				line += lines
				at = stop + 1
			else
				at = string.find(source, "\n", at, true) or length + 1
			end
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

		if starts == DIGIT or byte == 46 and string.find(source, "^%d", at + 1) then
			local _, stop = string.find(source, "^0[xXbB][%x_]*", at)
			if not stop then _, stop = string.find(source, "^[%d_]*%.?[%d_]*", at) end
			local _, exponent = string.find(source, "^[eE][%+%-]?[%d_]+", (stop :: number) + 1)
			push("number", exponent or stop :: number)
			continue
		end

		local text: string = string.char(byte)
		local longer: { string }? = OPS[byte]
		if longer then
			for _, op: string in longer do
				if string.sub(source, at, at + #op - 1) == op then
					text = op
					break
				end
			end
		end
		if starts ~= MARK then return nil, `line {line} has a character that isn't Luau` end

		local top = open[#open]
		if text == "}" and top and top.kind == HOLE then
			table.remove(open)
			local problem = quoted(96)
			if problem then return nil, problem end
			continue
		end
		local stop: number = at + #text - 1
		count += 1
		tokens[count] = { kind = "op", text = text, start = at, stop = stop, line = line, lastLine = line }
		at = stop + 1
		if text == "(" or text == "[" or text == "{" then
			table.insert(open, { index = count, kind = text :: string })
		elseif CLOSES[text] then
			if not top or top.kind ~= CLOSES[text] then return nil, `the {text} on line {line} closes nothing` end
			table.remove(open)
			pair[top.index] = count
			pair[count] = top.index
		end
	end
	if #open > 0 and count < most then return nil, `the bracket on line {tokens[open[#open].index].line} never closes` end
	return { tokens = tokens, pair = pair }, nil
end

return LuauLexer
