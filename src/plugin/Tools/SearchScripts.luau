--!strict

local Bridge = require(script.Parent.Parent.Bridge)
local fnv = require(script.Parent.Parent.Lib.Fnv)
local Path = require(script.Parent.Parent.Path)
local Query = require(script.Parent.Parent.Lib.Query)
local Reply = require(script.Parent.Parent.Exec.Reply)
local Scope = require(script.Parent.Parent.Exec.Scope)
local Serialize = require(script.Parent.Parent.Exec.Serialize)

local DEFAULT_MAX_RESULTS = 40
local HARD_MAX_RESULTS = 200
local MAX_CONTEXT = 10
local MAX_LINE_CHARS = 240

type Result = Reply.Result

local Tool = {}

Tool.Definition = {
	name = "search_scripts",
	description = "Searches the source of every script under a root and returns the matching "
		.. "lines with their paths. The pattern is a Luau string pattern, not a regex -- use "
		.. "%w and %s, and escape a literal dot as %.. Reads what Studio currently has, which "
		.. "isn't always what's on disk -- pass drift = true instead of a pattern to get the "
		.. "list of scripts where the two disagree.",
	inputSchema = {
		type = "object",
		properties = {
			pattern = {
				type = "string",
				description = "Luau string pattern to search for. Required unless drift is set.",
			},
			drift = {
				type = "boolean",
				description = "Skip searching and instead report every script whose source no "
					.. 'longer matches the file Rojo syncs it from. Answers "is Studio showing '
					.. 'me the same code as the repo" in one call.',
			},
			root = {
				type = "string",
				description = 'Dotted path to search under, like "ServerScriptService". Defaults to the whole place.',
			},
			contextLines = {
				type = "integer",
				description = "Lines of surrounding source to show around each hit. Defaults to 0.",
				minimum = 0,
				maximum = MAX_CONTEXT,
			},
			maxResults = {
				type = "integer",
				description = "Stop after this many matching lines. Defaults to 40.",
				minimum = 1,
				maximum = HARD_MAX_RESULTS,
			},
		},
	},
	tags = { title = "Search Scripts", readOnly = true, idempotent = true },
}

-- The server hashes the file on disk the same way.
local function fingerprint(source: string): number
	-- Line endings and a trailing newline are the editor's business, not a real difference.
	return fnv((source:gsub("\r\n", "\n"):gsub("%s+$", "")))
end

-- A minified line would be most of the reply, so only what surrounds the match is shown.
local function clipLine(line: string, matchStart: number): string
	if #line <= MAX_LINE_CHARS then return line end
	local first: number = math.max(1, matchStart - MAX_LINE_CHARS // 3)
	local clipped: string = Serialize.Clip(line, MAX_LINE_CHARS, first)
	return `{if first > 1 then "…" else ""}{clipped}… ({#line} chars)`
end

local function checkDrift(root: Instance): Result
	local scripts = {}
	local unreadable = 0
	for _, instance in Query.Scripts(root) do
		Scope.Breathe()
		local readable, source = pcall(function()
			return (instance :: any).Source
		end)
		if not readable or type(source) ~= "string" then
			unreadable += 1
			continue
		end
		table.insert(scripts, {
			path = Path.Names(instance),
			className = instance.ClassName,
			hash = fingerprint(source),
		})
	end

	local ok, payload = Bridge.Request("source/drift", { scripts = scripts, root = Path.Names(root) }, 30)
	if not ok then
		return Reply.Fail(tostring(payload))
	end

	local drift = payload.drift or {}
	if #drift == 0 then
		local text = `Studio and {payload.projectPath} agree on all {#scripts} script(s).`
		if unreadable > 0 then
			text ..= ` {unreadable} couldn't be read -- allow script injection for Gizmo in Plugin Management.`
		end
		return Reply.Text(text)
	end

	local lines = { `{#drift} of {#scripts} script(s) disagree with {payload.projectPath}:` }
	for _, entry in drift do
		local where = if entry.file then ` -> {entry.file}` else ""
		table.insert(lines, `  {entry.problem}: {entry.path}{where}`)
	end
	table.insert(lines, "")
	table.insert(lines, '"not in studio" means the file exists but never synced; "not on disk"')
	table.insert(lines, "means the script was made in Studio and Rojo has nothing to write it to.")

	return Reply.Text(table.concat(lines, "\n"))
end

local function splitLines(source: string): { string }
	local normalizedSource: string = string.gsub(source, "\r\n", "\n")
	return string.split(normalizedSource, "\n")
end

local function invalidPattern(problem: unknown): Result
	return Reply.Fail(`pattern isn't valid: {problem}`)
end

function Tool.Run(
	arguments: { pattern: string?, root: string?, contextLines: number?, maxResults: number?, drift: boolean? }
): Result
	local root: Instance = game
	if type(arguments.root) == "string" and arguments.root ~= "" then
		local found, why = Path.Resolve(arguments.root :: string)
		if not found then
			return Reply.Fail(why :: string)
		end
		root = found
	end

	if arguments.drift then
		return checkDrift(root)
	end

	local pattern = arguments.pattern
	if type(pattern) ~= "string" or pattern == "" then
		return Reply.Fail("pass either a pattern to search for or drift = true")
	end
	local valid, problem = pcall(string.find, "", pattern)
	if not valid then return invalidPattern(problem) end

	local startsAtLine: boolean = string.sub(pattern, 1, 1) == "^"
	local endsAtLine: boolean = string.sub(pattern, -1) == "$"
	local hasFrontier: boolean = string.find(pattern, "%f", 1, true) ~= nil
	local checkWholeSource: boolean = not startsAtLine and not endsAtLine and not hasFrontier

	local context = math.clamp(arguments.contextLines or 0, 0, MAX_CONTEXT)
	local limit = math.clamp(arguments.maxResults or DEFAULT_MAX_RESULTS, 1, HARD_MAX_RESULTS)

	local out = {}
	local hits = 0
	local unreadable = 0
	local truncated = false

	for _, instance in Query.Scripts(root) do
		Scope.Breathe()
		-- Reading Source needs the same script injection permission writing it does.
		local readable, source = pcall(function()
			return (instance :: any).Source
		end)
		if not readable or type(source) ~= "string" then
			unreadable += 1
			continue
		end
		if checkWholeSource then
			local searched, sourceMatch = pcall(string.find, source, pattern)
			if not searched then return invalidPattern(sourceMatch) end
			if not sourceMatch then continue end
		end

		local lines: { string } = splitLines(source)
		local lastLine: number = 0
		local path: string = instance:GetFullName()
		for number, line in lines do
			local searched, lineMatch = pcall(string.find, line, pattern)
			if not searched then return invalidPattern(lineMatch) end
			if not lineMatch then continue end
			if hits >= limit then
				truncated = true
				break
			end
			hits += 1

			if lastLine == 0 then
				table.insert(out, path)
			end

			local firstLine: number = math.max(number - context, lastLine + 1)
			local endLine: number = math.min(number + context, #lines)
			local shown: string = clipLine(line, lineMatch)
			if context == 0 then
				table.insert(out, `{number}: {string.match(shown, "^%s*(.*)$")}`)
				lastLine = number
				continue
			end
			if number <= lastLine then
				local hitIndex: number = #out - (lastLine - number)
				out[hitIndex] = `>{number}: {shown}`
			end
			for index: number = firstLine, endLine do
				table.insert(out, if index == number then `>{index}: {shown}` else ` {index}: {clipLine(lines[index], 1)}`)
			end
			lastLine = endLine
		end
		if truncated then
			break
		end
	end

	if hits == 0 then
		local text = `no script under {if root == game then "the place" else root:GetFullName()} matched`
		if unreadable > 0 then
			text ..= `. {unreadable} script(s) couldn't be read -- allow script injection for Gizmo in Plugin Management`
		end
		return Reply.Text(text)
	end

	if truncated then
		table.insert(out, `-- stopped at {limit} matches; narrow the pattern or the root`)
	end
	if unreadable > 0 then
		table.insert(out, `-- {unreadable} script(s) couldn't be read (script injection not allowed)`)
	end

	return Reply.Text(table.concat(out, "\n"))
end

return Tool
