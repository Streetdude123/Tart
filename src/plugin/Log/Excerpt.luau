--!strict

-- What a run printed, as much of it as a reply has room for.

local Buffer = require(script.Parent.Buffer)
local Serialize = require(script.Parent.Parent.Exec.Serialize)

local MAX_LINES = 200
local MAX_CHARS = 6000
local HEAD_SHARE = 0.6

-- The first and last lines printed, how many are missing before and between them, and whether any are. `gone` is how
-- many the log buffer had already let go of.
return function(logged: { Buffer.Entry }, gone: number): ({ string }, boolean)
	local lines: { string } = table.create(#logged)
	local clipped: boolean = gone > 0
	for index, entry in logged do
		local text: string = entry.text
		local kept: string = Serialize.Clip(text, MAX_CHARS * (1 - HEAD_SHARE) - 100)
		if #kept < #text then
			clipped = true
			kept ..= ` …(+{#text - #kept} more chars; use get_logs for full output)`
		end
		-- Indented, so a printed line can't pass for another message, or for a part of the reply.
		lines[index] = `  [{entry.severity}] {string.gsub(kept, "\n", "\n    ")}{if entry.locals then `\n    {entry.locals}` else ""}`
	end

	local total: number = #lines
	local function fit(from: number, step: number, share: number): number
		local count: number, chars: number = 0, 0
		while count < total and count < MAX_LINES * share do
			chars += #lines[from + step * count] + 1
			if chars > MAX_CHARS * share then break end
			count += 1
		end
		return count
	end
	local head: number, tail: number = fit(1, 1, HEAD_SHARE), fit(total, -1, 1 - HEAD_SHARE)
	local whole: boolean = total <= MAX_LINES and #table.concat(lines, "\n") <= MAX_CHARS
	local kept: { string } = if gone > 0 then { `  …({gone} earlier lines are lost; Tart holds the newest {total})` } else {}
	if whole or head + tail >= total then return table.move(lines, 1, total, #kept + 1, kept), clipped end

	table.move(lines, 1, head, #kept + 1, kept)
	table.insert(kept, `  …(+{total - head - tail} lines dropped; use get_logs for full output)`)
	return table.move(lines, total - tail + 1, total, #kept + 1, kept), true
end
