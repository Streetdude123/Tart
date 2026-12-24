--!strict

local Buffer = require(script.Parent.Parent.Log.Buffer)
local Reply = require(script.Parent.Parent.Exec.Reply)

local DEFAULT_COUNT = 50
local MAX_COUNT = 300

type Result = Reply.Result

local Tool = {}

Tool.Definition = {
	name = "get_logs",
	description = "Reads Studio's output window from a buffer the plugin has been filling since "
		.. "it loaded. This is how you see an error thrown by the place's own scripts -- run_luau "
		.. "only ever shows you output from its own snippet.",
	inputSchema = {
		type = "object",
		properties = {
			context = {
				type = "string",
				description = "Whose output window. During a playtest the game's own prints and errors "
					.. "are in server and client, not plugin (Studio's edit session, the default).",
				enum = { "plugin", "server", "client" },
			},
			player = {
				type = "integer",
				description = "Which test client, 1-based. Only meaningful with context client.",
				minimum = 1,
				maximum = 8,
			},
			count = {
				type = "integer",
				description = "How many of the most recent lines to return. Defaults to 50.",
				minimum = 1,
				maximum = MAX_COUNT,
			},
			severity = {
				type = "string",
				description = "Only lines at this level. Defaults to everything.",
				enum = { "print", "info", "warn", "error" },
			},
			sinceSeconds = {
				type = "number",
				description = "Only lines logged in the last this many seconds.",
				minimum = 1,
			},
			raw = {
				type = "boolean";
				description = "One full line per message. By default a time covers the lines after it, plain prints have no "
					.. "[level], #N alone repeats the message marked #N, xN is a run of it, and a stack is one line, innermost call first.";
			};
			match = {
				type = "string",
				description = "Only lines matching this Luau string pattern (not a regex).",
			},
		},
	},
	tags = { title = "Get Logs", readOnly = true },
}

-- One thing that was logged. An error owns the stack Studio logs after it.
export type Message = {
	time: number;
	severity: string;
	text: string?;
	stack: string?;
	locals: string?;
	first: number;
	last: number;
}

-- A print that reads like the reply's own marks gets its level spelled out, so it can't pass for one.
local LOOKS_LIKE_A_MARK: { string } = {
	"^%[print%] ", "^%[info%] ", "^%[warn%] ", "^%[error%] ", "^#%d", "^x%d", "^%d%d:%d%d:%d%d", "^%-%- ", "^  at ", "^  locals", "^| ",
}

local function frameText(line: string): string
	local path: string?, number: string?, rest: string? = string.match(line, "^Script '(.-)', Line (%d+)(.*)$")
	if not path then return line end
	local caller: string = string.gsub(rest :: string, "^ %- ", " ")
	return `{path}:{number}{string.gsub(caller, "^ function ", " ")}`
end

-- Studio logs an error's stack as separate lines between two markers. Returns it as one line, and where it ends.
local function readStack(entries: { Buffer.Entry }, first: number): (string?, number)
	local opening: Buffer.Entry? = entries[first]
	if not opening or opening.text ~= "Stack Begin" then return nil, first end
	local frames: { string } = {}
	for index: number = first + 1, #entries do
		local entry: Buffer.Entry = entries[index]
		if entry.severity ~= opening.severity or entry.text == "Stack Begin" then break end
		if entry.text == "Stack End" then return table.concat(frames, " < "), index end
		table.insert(frames, frameText(entry.text))
	end
	return nil, first
end

local function readMessages(entries: { Buffer.Entry }): { Message }
	local messages: { Message } = {}
	local index: number = 1
	while index <= #entries do
		local entry: Buffer.Entry = entries[index]
		local message: Message = { time = entry.time, severity = entry.severity, first = index, last = index, locals = entry.locals }
		local stack: string?, last: number = readStack(entries, index)
		if not stack then
			message.text = entry.text
			if entry.severity == "error" then
				stack, last = readStack(entries, index + 1)
			end
		end
		if stack then
			message.stack = stack
			message.last = last
		end
		table.insert(messages, message)
		index = message.last + 1
	end
	return messages
end

local function renderMessage(message: Message): string
	local parts: { string } = {}
	local text: string? = message.text
	if text then
		local isPlain: boolean = message.severity == "print"
		for _, mark: string in LOOKS_LIKE_A_MARK do
			isPlain = isPlain and not string.find(text, mark)
		end
		local shown: string = string.gsub(text, "\n", "\n| ")
		table.insert(parts, if isPlain then shown else `[{message.severity}] {shown}`)
	end
	if message.stack then
		table.insert(parts, `  at {string.gsub(message.stack, "\n", "\n| ")}`)
	end
	return table.concat(parts, "\n")
end

local function renderMessages(messages: { Message }): { string }
	local lines: { string } = {}
	local seen: { [string]: { line: number, count: number, time: string, locals: string? } } = {}
	local shownTime: string = ""
	local index: number = 1
	while index <= #messages do
		local message: Message = messages[index]
		local rendered: string = renderMessage(message)
		local run: number = 1
		while messages[index + run] and messages[index + run].time == message.time do
			if renderMessage(messages[index + run]) ~= rendered then break end
			run += 1
		end
		local locals: string? = nil
		for at = index, index + run - 1 do
			locals = locals or messages[at].locals
		end
		index += run

		local timestamp: string = os.date("%H:%M:%S", message.time) :: string
		local time: string = if timestamp == shownTime then "" else `{timestamp} `
		shownTime = timestamp
		local times: string = if run > 1 then `x{run} ` else ""
		local earlier = seen[rendered]
		if earlier then
			earlier.count += run
			earlier.locals = earlier.locals or locals
			table.insert(lines, `{time}{times}#{earlier.line}`)
			continue
		end
		table.insert(lines, `{times}{rendered}`)
		seen[rendered] = { line = #lines, count = run, time = time, locals = locals }
	end

	for _, first in seen do
		local total: string = if first.count > 1 then `#{first.line} ({first.count} total) ` else ""
		lines[first.line] = `{first.time}{total}{lines[first.line]}{if first.locals then `\n  {first.locals}` else ""}`
	end
	return lines
end

-- What a line-per-entry reply shows, for the messages kept.
local function renderRaw(entries: { Buffer.Entry }, messages: { Message }): { string }
	local lines: { string } = {}
	for _, message: Message in messages do
		for index: number = message.first, message.last do
			local entry: Buffer.Entry = entries[index]
			table.insert(lines, `{os.date("%H:%M:%S", entry.time)} [{entry.severity}] {entry.text}{if entry.locals then `\n  {entry.locals}` else ""}`)
		end
	end
	return lines
end

function Tool.Run(arguments: { count: number?, severity: string?, sinceSeconds: number?, match: string?, raw: boolean? }): Result
	local all, dropped = Buffer.Since(0)
	local severity = arguments.severity
	local match = arguments.match
	local cutoff = if arguments.sinceSeconds then os.time() - arguments.sinceSeconds else nil

	if match then
		-- A bad pattern raises rather than returning nothing, and "malformed pattern" is a
		-- much more useful answer than an empty log.
		local ok, problem = pcall(string.find, "", match)
		if not ok then
			return Reply.Fail(`match isn't a valid pattern: {problem}`)
		end
	end

	local kept: { Message } = {}
	local keptLines: number = 0
	for _, message in readMessages(all) do
		if severity and message.severity ~= severity then
			continue
		end
		if cutoff and message.time < cutoff then
			continue
		end
		local found: boolean = match == nil
		for index = message.first, message.last do
			found = found or string.find(all[index].text, match :: string) ~= nil
		end
		if not found then
			continue
		end
		table.insert(kept, message)
		keptLines += message.last - message.first + 1
	end

	if #kept == 0 then
		local gone: string = if dropped > 0 then `; {dropped} older lines are no longer held` else ""
		return Reply.Text(`no log lines matched{gone}`)
	end

	-- Counted in Studio's lines, but a message is never cut in two.
	local count = math.clamp(arguments.count or DEFAULT_COUNT, 1, MAX_COUNT)
	local shownLines: number = 0
	local first: number = #kept + 1
	while first > 1 and shownLines < count do
		first -= 1
		shownLines += kept[first].last - kept[first].first + 1
	end
	local shown: { Message } = table.move(kept, first, #kept, 1, {})
	local lines: { string } = if arguments.raw then renderRaw(all, shown) else renderMessages(shown)

	if first > 1 or dropped > 0 then
		local gone: string = if dropped > 0 then `, {dropped} older no longer held` else ""
		table.insert(lines, 1, `-- the last {shownLines} of {keptLines} lines{gone}`)
	end

	return Reply.Text(table.concat(lines, "\n"))
end

return Tool
