--!strict

-- What to tell an agent about anything `error` was called with, tables and nil included.

local Host = require(script.Parent.Host)
local LuauLexer = require(script.Parent.Parent.Lib.LuauLexer)
local Serialize = require(script.Parent.Serialize)

local Failure = {
	-- What code sees as `tart`. Env sets it, because Env requires what requires this module.
	Vocabulary = {} :: { [string]: any },
}

-- What follows the name of something nil, for each error that using it raises.
local USES: { [string]: { [string]: boolean } } = {
	["attempt to call a nil value"] = { ["("] = true, ["{"] = true, string = true },
	["attempt to index nil"] = { ["."] = true, [":"] = true, ["["] = true },
}
local DECLARES: { [string]: boolean } = { ["local"] = true, ["function"] = true }

-- Which name on `tart` the line that failed uses as if it were a global. Asked only once code has failed, since a
-- look at every global it reads would cost its speed.
local function unprefixed(problem: string, source: string): string?
	local line: number?, uses: { [string]: boolean }? = nil, nil
	for message, after in USES do
		local at = string.match(problem, `:(%d+): {message}`)
		if at then line, uses = tonumber(at), after end
	end
	if not line or not uses then return nil end
	local lexed = LuauLexer.Lex(source)
	if not lexed then return nil end
	local tokens = lexed.tokens
	local found: string? = nil
	local own: { [string]: boolean } = {}
	for index, token in tokens do
		if token.kind ~= "name" or Failure.Vocabulary[token.text] == nil then continue end
		local before, after = tokens[index - 1], tokens[index + 1]
		if before and (before.text == "." or before.text == ":") then continue end
		if (before and DECLARES[before.text]) or (after and after.text == "=") then own[token.text] = true end
		if found or token.line ~= line or not after then continue end
		if uses[after.text] or uses[after.kind] then found = token.text end
	end
	return if found and not own[found] then found else nil
end

function Failure.Text(problem: any, source: string?): string
	if type(problem) == "string" then
		local name = if source then unprefixed(problem, source) else nil
		return Host.Explain(if name then `{problem}. {name} is tart.{name}` else problem)
	end
	if problem == nil then return "error() was called without a message" end
	-- An error object that can describe itself does it better than its fields would.
	local described: boolean, own: any = pcall(tostring, problem)
	if described and not string.find(own, "^table: 0x") then return own end
	local rendered: boolean, fields: any = pcall(Serialize.Render, problem)
	return if rendered then fields else `an error {typeof(problem)} that can't be read`
end

return Failure
