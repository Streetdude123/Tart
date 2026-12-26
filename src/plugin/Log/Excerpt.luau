--!strict

-- What a run printed, as much of it as a reply has room for.

local Buffer = require(script.Parent.Buffer)
local Fold = require(script.Parent.Fold)
local Serialize = require(script.Parent.Parent.Exec.Serialize)

local MAX_LINES = 200
local MAX_CHARS = 6000
local HEAD_SHARE = 0.6
local MAX_TEXT = MAX_CHARS * (1 - HEAD_SHARE) - 100
local MAX_STACK = 1000
-- The most that folding adds to a line, and the most a line of only marks has.
local MARK_CHARS = 30

-- The first and last lines printed, folded, how many are missing before and between them, and whether any are. `gone` is
-- how many the log buffer had already let go of. `elsewhere` is how the reader gets those that are left out.
return function(logged: { Buffer.Entry }, gone: number, elsewhere: string?): ({ string }, boolean)
	local where: string = elsewhere or "; use get_logs for full output"
	local clipped: boolean = gone > 0
	local function clip(text: string, limit: number): string
		local kept: string = Serialize.Clip(text, limit)
		if #kept == #text then return text end
		clipped = true
		return `{kept} …(+{#text - #kept} more chars{where})`
	end
	local cut: Fold.Message? = nil
	local missing: number = 0
	local function show(message: Fold.Message): string
		if message == cut then return `…(+{missing} lines dropped{where})` end
		local text: string = `[{message.severity}] {string.gsub(clip(message.text or "", MAX_TEXT), "\n", "\n  ")}`
		return if message.stack then `{text}\n  at {clip(message.stack, MAX_STACK)}` else text
	end
	-- Indented, so a printed line can't pass for another message, or for a part of the reply.
	local function fold(messages: { Fold.Message }): { string }
		local lines: { string } = Fold.Lines(messages, show, false)
		for index, line in lines do
			lines[index] = `  {string.gsub(line, "\n", "\n  ")}`
		end
		return lines
	end

	local messages: { Fold.Message } = Fold.Messages(logged)
	local total: number = #messages
	local function fit(from: number, step: number, share: number): number
		local seen: { [string]: boolean } = {}
		local last: string? = nil
		local count: number, lines: number, chars: number = 0, 0, 0
		while count < total do
			local message: Fold.Message = messages[from + step * count]
			local key: string = Fold.Key(message)
			if key ~= last then
				lines += 1
				chars += MARK_CHARS + if seen[key] then 0 else #fold({ message })[1]
			end
			if lines > MAX_LINES * share or chars > MAX_CHARS * share then break end
			seen[key], last = true, key
			count += 1
		end
		return count
	end

	local lines: { string } = fold(messages)
	if #lines > MAX_LINES or #table.concat(lines, "\n") > MAX_CHARS then
		local head: number, tail: number = fit(1, 1, HEAD_SHARE), fit(total, -1, 1 - HEAD_SHARE)
		if head + tail < total then
			clipped = true
			missing = messages[total - tail].last - (if head > 0 then messages[head].last else 0)
			local gap: Fold.Message = { time = 0, severity = "", first = 0, last = 0 }
			cut = gap
			local kept: { Fold.Message } = table.move(messages, 1, head, 1, {})
			table.insert(kept, gap)
			-- Folded together, so a mark never points at a line that was left out.
			lines = fold(table.move(messages, total - tail + 1, total, #kept + 1, kept))
		end
	end
	if gone > 0 then table.insert(lines, 1, `  …({gone} earlier lines are lost; Tart holds the newest {#logged})`) end
	return lines, clipped
end
