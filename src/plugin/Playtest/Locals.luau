--!strict

-- One short line of the variables an error left behind, from what ScriptDebuggerService shows of its stack.

local Serialize = require(script.Parent.Parent.Exec.Serialize)

export type Frame = { Id: number, ScriptPath: string, Line: number }
export type Variable = { Name: string, Value: string, Type: string, Scope: any, VariablesReference: number }
export type Reader = {
	Variables: (frame: Frame) -> { Variable },
	Children: (reference: number) -> { Variable },
	-- The code on the frame's line: "" when it can't be read, nil when the script isn't the game's.
	Code: (frame: Frame) -> string?,
}

-- The published types lack it.
local ScopeKind: any = (Enum :: any).ScriptVariableScope

local MAX_FRAMES = 3
local MAX_NAMES = 6
local MAX_FIELDS = 4
local MAX_LINE = 140
local MAX_TEXT = 40
-- Shorter runs of letters and digits are more likely names than keys.
local KEY_LENGTH = 20
-- By the names Studio's debugger has for them.
local NEVER_SHOWN: { [string]: boolean } = { Function = true, Thread = true, LazyTable = true, null = true }
local SECRET: { string } = { "token", "secret", "passw", "apikey", "api_key", "privatekey", "private_key", "authoriz", "credential", "cookie", "webhook" }

local Locals = {}

local function withoutKeys(text: string): string
	return (string.gsub(text, "[%w%-_%+=]+", function(run: string): string
		local isKey = #run >= KEY_LENGTH and string.find(run, "%d") and string.find(run, "%a")
		return if isKey then `{string.sub(run, 1, 4)}…` else run
	end))
end

local function isSecret(name: string): boolean
	for _, word in SECRET do
		if string.find(string.lower(name), word, 1, true) then return true end
	end
	return false
end

local function valueOf(variable: Variable): string
	if isSecret(variable.Name) then return "<hidden>" end
	local text = withoutKeys((string.gsub(tostring(variable.Value), "%s+", " ")))
	-- An instance's properties follow its name.
	if variable.Type == "Instance" then text = string.match(text, "^(.-) {") or text end
	local kept = Serialize.Clip(text, MAX_TEXT)
	if #kept < #text then kept ..= "…" end
	return if variable.Type == "string" then `"{kept}"` else kept
end

-- One level of a table, since what it's missing is often why the line failed.
local function fieldsOf(variable: Variable, reader: Reader): string?
	if isSecret(variable.Name) or variable.VariablesReference <= 0 then return nil end
	local shown: { string } = {}
	local children = reader.Children(variable.VariablesReference)
	for _, child in children do
		if #shown == MAX_FIELDS then break end
		if NEVER_SHOWN[child.Type] then continue end
		table.insert(shown, `{string.match(child.Name, '^"(.*)"$') or child.Name} = {valueOf(child)}`)
	end
	if #shown == 0 and #children > 0 then return nil end
	return `\{{table.concat(shown, ", ")}{if #children > #shown then ", …" else ""}}`
end

local function describe(message: string, code: string, variables: { Variable }, reader: Reader): string?
	local onLine: { string }, others: { string } = {}, {}
	local known: { [string]: boolean } = {}
	-- Studio also reads a variable as nil once nothing uses it any more, so nil only counts where it can be the cause.
	local isAboutNil = string.find(message, "nil", 1, true) ~= nil
	for _, variable in variables do
		local name = variable.Name
		if known[name] or not string.find(name, "^%a[%w_]*$") then continue end
		known[name] = true
		local isUsed = string.find(code, `%f[%w_]{name}%f[^%w_]`) ~= nil
		local value: string? = nil
		if variable.Type == "null" then
			value = if isUsed and isAboutNil and variable.Scope ~= ScopeKind.Global then "nil" else nil
		elseif not isUsed and variable.Scope ~= ScopeKind.Local or variable.Scope == ScopeKind.Global then
			continue
		elseif variable.Type == "LazyTable" then
			value = if isUsed then fieldsOf(variable, reader) else nil
		elseif not NEVER_SHOWN[variable.Type] then
			local isInMessage = variable.Type == "string" and #variable.Value > 8 and string.find(message, variable.Value, 1, true)
			value = if isInMessage then nil else valueOf(variable)
		end
		if value then table.insert(if isUsed then onLine else others, `{name} = {value}`) end
	end

	table.move(others, 1, #others, #onLine + 1, onLine)
	local kept: { string }, length = {}, 0
	for _, text in onLine do
		length += #text + 2
		if #kept == MAX_NAMES or #kept > 0 and length > MAX_LINE then break end
		table.insert(kept, text)
	end
	return if #kept > 0 then table.concat(kept, ", ") .. (if #onLine > #kept then ", …" else "") else nil
end

-- Nothing when there is nothing worth reading. An innermost function that only raises has little, so its callers are asked too.
function Locals.Describe(message: string, frames: { Frame }, reader: Reader): string?
	local asked = 0
	for _, frame in frames do
		local code = reader.Code(frame)
		if not code then continue end
		asked += 1
		if asked > MAX_FRAMES then break end
		local text = describe(message, code, reader.Variables(frame), reader)
		if text then return if asked == 1 then `locals: {text}` else `locals at {frame.ScriptPath}:{frame.Line}: {text}` end
	end
	return nil
end

return Locals
