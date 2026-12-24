--!strict
--!native
--!optimize 2

-- LuauLexer's tokens with block structure on top: which function, loop or `if` each
-- token sits inside. Not a parser -- it knows nothing about expressions -- but it's exactly enough
-- to answer "is this call inside a per-frame handler" (Lint) and "where does this function's body
-- start, and which returns are its own" (MarkLines) without either of them lexing strings and
-- comments themselves.

local LuauLexer = require(script.Parent.LuauLexer)

local LuauScan = {}

export type Token = LuauLexer.Token

export type Block = {
	-- function | loop | if | do | repeat
	kind: string,
	-- Index of the opening token (the `function`, `do`, `if`, `repeat`, or the `while`/`for`).
	open: number,
	-- Index of the closing `end`/`until`, filled in when it's found.
	close: number?,
	-- Functions only: the declared name ("Combat.ResolveHit", "local step", "" for anonymous),
	-- and the signal name when it's the argument of `:Connect(` ("Heartbeat").
	name: string?,
	connect: string?,
	-- Functions only: index of the first token of the body.
	body: number?,
	parent: number?,
}

export type Scan = {
	tokens: { Token },
	blocks: { Block },
	-- blockOf[i] is the index into blocks of the innermost block containing token i, or nil at
	-- top level.
	blockOf: { number? },
}

-- Tokens after which an `if` is an expression, not a statement.
local EXPRESSION_LEAD = { ["return"] = true, ["and"] = true, ["or"] = true, ["not"] = true, ["in"] = true }
-- Operators that can end a statement, a type included, so an `if` after one starts the next.
local ENDS: { [string]: boolean } = { [")"] = true, ["}"] = true, ["]"] = true, ["..."] = true, ["?"] = true, [">"] = true, [";"] = true }

local STATEMENT_START = {
	["local"] = true,
	["if"] = true,
	["for"] = true,
	["while"] = true,
	["return"] = true,
	["do"] = true,
	["repeat"] = true,
	["function"] = true,
	["end"] = true,
	["break"] = true,
}

-- Where a function body starts, given the index of its `(`. Skips the parameter list and, if
-- there is one, the return type -- which has no terminator of its own, so this reads on until a
-- token that can only be the start of a statement.
local function bodyStart(tokens: { Token }, paren: number): number
	local depth = 0
	local index = paren
	while index <= #tokens do
		local text = tokens[index].text
		if text == "(" then
			depth += 1
		elseif text == ")" then
			depth -= 1
			if depth == 0 then
				break
			end
		end
		index += 1
	end
	index += 1
	local after = tokens[index]
	if not after or after.text ~= ":" then
		return index
	end
	-- A return type. Balance brackets; at depth 0 the body begins at a statement keyword, or at a
	-- name that directly follows something a type can end with.
	index += 1
	depth = 0
	while index <= #tokens do
		local token = tokens[index]
		local text = token.text
		if depth == 0 then
			if token.kind == "keyword" and STATEMENT_START[text] then
				return index
			end
			if token.kind == "name" or text == "(" then
				local previous = tokens[index - 1]
				if
					previous.kind == "name"
					or previous.kind == "number"
					or previous.text == ")"
					or previous.text == "}"
					or previous.text == "]"
					or previous.text == "?"
					or previous.text == ">"
				then
					return index
				end
			end
		end
		if text == "(" or text == "{" or text == "[" or text == "<" then
			depth += 1
		elseif text == ")" or text == "}" or text == "]" or text == ">" then
			depth -= 1
		end
		index += 1
	end
	return index
end

-- The declared name of a function statement, read backwards from its `function` keyword and
-- forwards to its `(`.
local function functionName(tokens: { Token }, at: number): string
	local parts = {}
	local index = at + 1
	while tokens[index] and tokens[index].text ~= "(" do
		table.insert(parts, tokens[index].text)
		index += 1
	end
	local name = table.concat(parts)
	local before = tokens[at - 1]
	if before and before.text == "local" then
		return `local {name}`
	end
	return name
end

-- How far back a function's own call is looked for, so a long table of functions stays cheap to read.
local CALL_REACH = 60

-- The bracket that opens what token `at` is inside of, reading backwards.
local function openerBefore(tokens: { Token }, at: number): number?
	local depth = 0
	for index = at, math.max(at - CALL_REACH, 1), -1 do
		local text = tokens[index].text
		if text == ")" or text == "}" or text == "]" then
			depth += 1
		elseif text == "(" or text == "{" or text == "[" then
			if depth == 0 then return index end
			depth -= 1
		end
	end
	return nil
end

-- What runs the callback at token `at`, when that is an argument of `:Connect(` / `:Once(` / `:ConnectParallel(`
-- (the signal's name, or the name of the method that gave the signal) or of `:BindToRenderStep(`.
function LuauScan.ConnectedTo(tokens: { Token }, at: number): string?
	local before = tokens[at - 1]
	if not before or before.text ~= "(" and before.text ~= "," then return nil end
	local paren = openerBefore(tokens, at - 1)
	local method = if paren then tokens[paren - 1] else nil
	local colon = if paren then tokens[paren - 2] else nil
	if not paren or not method or not colon or colon.text ~= ":" then return nil end
	if method.text == "BindToRenderStep" then return method.text end
	if method.text ~= "Connect" and method.text ~= "Once" and method.text ~= "ConnectParallel" then return nil end
	local signal = paren - 3
	if tokens[signal] and tokens[signal].text == ")" then
		signal = (openerBefore(tokens, signal - 1) or 1) - 1
	end
	return if tokens[signal] then tokens[signal].text else nil
end

function LuauScan.Blocks(tokens: { Token }): Scan
	local blocks: { Block } = {}
	local blockOf: { number? } = table.create(#tokens)
	local stack: { number } = {}
	local pendingLoop = false
	-- For each `if` expression whose `else` hasn't come yet, how many blocks were open around it. It has exactly
	-- one `else`, which is what tells its `then` and `else` from a statement's.
	local choosing: { number } = {}
	local expects = false

	local function open(kind: string, index: number): Block
		local block: Block = { kind = kind, open = index, parent = stack[#stack] }
		table.insert(blocks, block)
		table.insert(stack, #blocks)
		return block
	end

	for index, token in tokens do
		blockOf[index] = stack[#stack]
		-- Whether the token before this one can only be followed by an expression.
		local wasExpecting = expects
		expects = false
		if token.kind ~= "keyword" then
			continue
		end
		local text = token.text

		if text == "function" then
			local block = open("function", index)
			local next = tokens[index + 1]
			if next and next.text == "(" then
				block.name = ""
				block.connect = LuauScan.ConnectedTo(tokens, index)
				block.body = bodyStart(tokens, index + 1)
			else
				block.name = functionName(tokens, index)
				local paren = index + 1
				while tokens[paren] and tokens[paren].text ~= "(" do
					paren += 1
				end
				block.body = bodyStart(tokens, paren)
			end
		elseif text == "while" or text == "for" then
			pendingLoop = true
		elseif text == "do" then
			if pendingLoop then
				pendingLoop = false
				open("loop", index)
			else
				open("do", index)
			end
		elseif text == "if" then
			-- `x = if a then b else c` is an expression and has no `end`.
			local previous = tokens[index - 1]
			local isExpression = wasExpecting
				or previous ~= nil
					and (
						previous.kind == "op" and not ENDS[previous.text]
						or EXPRESSION_LEAD[previous.text] == true
						or previous.kind == "string" and string.find(previous.text, "^[`}].*{$") ~= nil
					)
			if isExpression then
				table.insert(choosing, #stack)
			else
				open("if", index)
			end
		elseif text == "then" or text == "else" then
			expects = choosing[#choosing] == #stack
			if expects and text == "else" then table.remove(choosing) end
		elseif text == "repeat" then
			open("repeat", index)
		elseif text == "end" or text == "until" then
			local top = stack[#stack]
			if top then
				blocks[top].close = index
				table.remove(stack)
			end
		end
	end

	return { tokens = tokens, blocks = blocks, blockOf = blockOf }
end

-- Returns why not when the source can't be read.
function LuauScan.Scan(source: string): (Scan?, string?)
	local lexed, why = LuauLexer.Lex(source)
	return if lexed then LuauScan.Blocks(lexed.tokens) else nil, why
end

-- The innermost enclosing block of `kind` for token `index`, walking parents.
function LuauScan.Enclosing(scan: Scan, index: number, kind: string): Block?
	local at = scan.blockOf[index]
	while at do
		local block = scan.blocks[at]
		if block.kind == kind then
			return block
		end
		at = block.parent
	end
	return nil
end

return LuauScan
