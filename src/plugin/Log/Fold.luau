--!strict

-- What was logged, told in as few lines as say it all: an error's stack in one line, and what repeats only once.

local Buffer = require(script.Parent.Buffer)

local Fold = {}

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

function Fold.Messages(entries: { Buffer.Entry }): { Message }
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

-- Two messages with the same key say the same.
function Fold.Key(message: Message): string
	return `{message.severity}\0{message.text or "\0"}\0{message.stack or "\0"}`
end

-- `show` is how a message reads without its marks, which are: xN for a run of it, #N (T total) for one that comes again,
-- and #N alone for the message marked so.
function Fold.Lines(messages: { Message }, show: (message: Message) -> string, hasTimes: boolean): { string }
	local lines: { string } = {}
	local seen: { [string]: { line: number, count: number, time: string, locals: string? } } = {}
	local shownTime: string = ""
	local index: number = 1
	while index <= #messages do
		local message: Message = messages[index]
		local key: string = Fold.Key(message)
		local run: number = 1
		while messages[index + run] and (not hasTimes or messages[index + run].time == message.time) do
			if Fold.Key(messages[index + run]) ~= key then break end
			run += 1
		end
		local locals: string? = nil
		for at = index, index + run - 1 do
			locals = locals or messages[at].locals
		end
		index += run

		local timestamp: string = if hasTimes then os.date("%H:%M:%S", message.time) :: string else ""
		local time: string = if timestamp == shownTime then "" else `{timestamp} `
		shownTime = timestamp
		local times: string = if run > 1 then `x{run} ` else ""
		local earlier = seen[key]
		if earlier then
			earlier.count += run
			earlier.locals = earlier.locals or locals
			table.insert(lines, `{time}{times}#{earlier.line}`)
			continue
		end
		table.insert(lines, `{times}{show(message)}`)
		seen[key] = { line = #lines, count = run, time = time, locals = locals }
	end

	for _, first in seen do
		local total: string = if first.count > 1 then `#{first.line} ({first.count} total) ` else ""
		lines[first.line] = `{first.time}{total}{lines[first.line]}{if first.locals then `\n  {first.locals}` else ""}`
	end
	return lines
end

return Fold
