--!strict

-- What run_timeline says at the end. A passing run gives its verdict, values and output, and so does one whose assertion gave a value to read (`passed` is nil); a failing
-- one adds the order things were written in, which only matters when something went wrong.

local Report = {}

type Write = { at: number, from: string, key: string }
type Snapshot = { values: { [string]: any }, writes: { Write }, notes: { string } }

local function times(count: number): string
	return if count > 1 then ` x{count}` else ""
end

local function writeLog(writes: { Write }): string
	local entries: { string } = {}
	local index = 1
	while index <= #writes do
		local first = writes[index]
		local count = 1
		while index + count <= #writes do
			local other = writes[index + count]
			if other.from ~= first.from or other.key ~= first.key then
				break
			end
			count += 1
		end
		local clock = string.format("+%.2fs", first.at - writes[1].at)
		table.insert(entries, `{clock} {first.from} {first.key}{times(count)}`)
		index += count
	end
	return table.concat(entries, ", ")
end

function Report.Render(
	passed: boolean?,
	verdict: string,
	snapshot: Snapshot,
	reused: string?,
	render: (value: any) -> string
): string
	local lines = { `{if passed == nil then "DONE" elseif passed then "PASS" else "FAIL"} -- {verdict}` }
	if reused then
		table.insert(lines, `reused the open playtest ({reused}): scripts edited since it started aren't in it`)
	end

	local keys: { string } = {}
	for key in snapshot.values do
		table.insert(keys, key)
	end
	table.sort(keys)
	if #keys > 0 then
		table.insert(lines, "ctx:")
	end
	for _, key in keys do
		table.insert(lines, `  {key} = {render(snapshot.values[key])}`)
	end

	if passed == false and #snapshot.writes > 0 then
		table.insert(lines, `writes: {writeLog(snapshot.writes)}`)
	end

	if #snapshot.notes > 0 then
		table.insert(lines, "notes and output:")
	end
	local index = 1
	while index <= #snapshot.notes do
		local note = snapshot.notes[index]
		local count = 1
		while snapshot.notes[index + count] == note do
			count += 1
		end
		table.insert(lines, `  {note}{times(count)}`)
		index += count
	end

	return table.concat(lines, "\n")
end

return Report
