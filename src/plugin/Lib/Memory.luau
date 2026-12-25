--!strict

-- Says which script's memory grows. Only `Read` touches the engine; the rest is spec'd in tests/.

local Failure = require(script.Parent.Parent.Exec.Failure)
local Scope = require(script.Parent.Parent.Exec.Scope)

local KB = 1024
local MB = 1024 * KB
local MOST_ROWS = 5
local MOST_CLASSES = 2
-- Roblox's own scripts and Tart's keep a few removed instances too.
local NOISE_BYTES = 8 * KB
local NOISE_HELD = 3
-- No script's size counts the instances themselves. A rough figure, only used to rank.
local INSTANCE_BYTES = KB
-- A minute of this is a megabyte, below which a verdict on lag has better things to say.
local LEAK_BYTES = 64 * KB
-- Less than this share of the other half's growth isn't steady.
local STEADY_SHARE = 0.2

-- What the engine answers. The depth differs, and a leaf may have no Children or an empty one.
type Tree = { Name: string, Size: number?, Children: { Tree }? }

type Usage = { bytes: number, held: { [string]: number }, heldTotal: number }

export type Reading = { bytes: number, scripts: { [string]: Usage } }

export type Growth = { name: string, amount: string, weight: number }

type Row = { path: string, now: Usage, before: Usage, score: number, isSteady: boolean, inFirstHalf: boolean }

local NOTHING: Usage = { bytes = 0, held = {}, heldTotal = 0 }

local Memory = {}

local function eachLeaf(root: Tree, visit: (leaf: Tree, parent: Tree) -> ())
	for _, child in root.Children or {} do
		if child.Children and #child.Children > 0 then
			eachLeaf(child, visit)
		else
			visit(child, root)
		end
	end
end

function Memory.Join(sizes: Tree, unparented: Tree): Reading
	local reading: Reading = { bytes = 0, scripts = {} }
	local function usage(path: string): Usage
		local found = reading.scripts[path] or { bytes = 0, held = {}, heldTotal = 0 }
		reading.scripts[path] = found
		return found
	end
	eachLeaf(sizes, function(leaf)
		local bytes = leaf.Size or 0
		usage(leaf.Name).bytes += bytes
		reading.bytes += bytes
	end)
	eachLeaf(unparented, function(leaf, holder)
		local count = leaf.Size or 0
		local held = usage(holder.Name)
		held.held[leaf.Name] = (held.held[leaf.Name] or 0) + count
		held.heldTotal += count
	end)
	return reading
end

local function sized(bytes: number): string
	if bytes >= MB then return string.format("%.1f MB", bytes / MB) end
	return if bytes >= KB then string.format("%.0f KB", bytes / KB) else string.format("%.0f B", bytes)
end

local function grown(bytes: number): string
	if math.abs(bytes) < KB then return "" end
	return ` ({if bytes < 0 then "-" else "+"}{sized(math.abs(bytes))})`
end

local function isSteady(first: number, second: number): boolean
	return math.min(first, second) > 0 and math.min(first, second) >= math.max(first, second) * STEADY_SHARE
end

local function rowsOf(readings: { Reading }): { Row }
	local isGrowth = #readings > 1
	local atFirst = if isGrowth then readings[1].scripts else {}
	local atHalf = if isGrowth then readings[2].scripts else {}
	local rows: { Row } = {}
	for path, now in readings[#readings].scripts do
		local before, halfway = atFirst[path] or NOTHING, atHalf[path] or NOTHING
		local bytes, held = now.bytes - before.bytes, now.heldTotal - before.heldTotal
		local hasBytes, hasHeld = bytes >= NOISE_BYTES, held >= NOISE_HELD
		if not hasBytes and not hasHeld then continue end

		local earlyBytes, earlyHeld = halfway.bytes - before.bytes, halfway.heldTotal - before.heldTotal
		local function weigh(someBytes: number, someHeld: number): number
			return (if hasBytes then someBytes else 0) + (if hasHeld then someHeld * INSTANCE_BYTES else 0)
		end
		local score = weigh(bytes, held)
		table.insert(rows, {
			path = path,
			now = now,
			before = before,
			score = score,
			isSteady = hasBytes and isSteady(earlyBytes, bytes - earlyBytes) or hasHeld and isSteady(earlyHeld, held - earlyHeld),
			inFirstHalf = weigh(earlyBytes, earlyHeld) > score / 2,
		})
	end
	table.sort(rows, function(a, b)
		if a.isSteady ~= b.isSteady then return a.isSteady end
		if a.score ~= b.score then return a.score > b.score end
		return a.path < b.path
	end)
	return rows
end

local function holding(row: Row, isGrowth: boolean): string?
	if row.now.heldTotal < NOISE_HELD then return nil end
	local classes: { { name: string, count: number, growth: number } } = {}
	for name, count in row.now.held do
		local growth = if isGrowth then count - (row.before.held[name] or 0) else 0
		if count > 0 then table.insert(classes, { name = name, count = count, growth = growth }) end
	end
	table.sort(classes, function(a, b)
		if a.growth ~= b.growth then return a.growth > b.growth end
		if a.count ~= b.count then return a.count > b.count end
		return a.name < b.name
	end)
	local parts: { string } = {}
	local others = 0
	for index, class in classes do
		if index > MOST_CLASSES then
			others += class.count
			continue
		end
		local growth = if class.growth > 0 then ` (+{class.growth})` else ""
		table.insert(parts, `{class.count} {if index == 1 then "removed " else ""}{class.name}{growth}`)
	end
	if others > 0 then table.insert(parts, `{others} others`) end
	return `holds {table.concat(parts, ", ")}`
end

local function sizeOf(row: Row, isGrowth: boolean): string
	local parts: { string } = {}
	if row.now.bytes >= KB then
		local growth = row.now.bytes - row.before.bytes
		table.insert(parts, sized(row.now.bytes) .. (if isGrowth and growth > 0 then grown(growth) else ""))
	end
	local held = holding(row, isGrowth)
	if held then table.insert(parts, held) end
	return table.concat(parts, ", ")
end

local function describe(row: Row, isGrowth: boolean): string
	local when = if not isGrowth then "" elseif row.isSteady then "; steady"
		else `; only in the {if row.inFirstHalf then "1st" else "2nd"} half`
	return `  {row.path}: {sizeOf(row, isGrowth)}{when}`
end

-- One reading ranks by size; three, from the start, middle and end of `seconds`, rank by growth.
function Memory.Describe(readings: { Reading }, seconds: number): string
	local isGrowth = #readings > 1
	local rows = rowsOf(readings)
	local last = readings[#readings]
	local total = `{sized(last.bytes)} in scripts`
	local window = string.format("memory over %gs", seconds)
	if isGrowth and #rows == 0 then return `{window}: no script grew, {total}` end

	local lines = {
		if isGrowth then `{window}, by growth: {total}{grown(last.bytes - readings[1].bytes)}` else `memory now, by size: {total}`,
	}
	for index = 1, math.min(#rows, MOST_ROWS) do
		table.insert(lines, describe(rows[index], isGrowth))
	end
	if isGrowth and #rows > MOST_ROWS then table.insert(lines, `  and {#rows - MOST_ROWS} more`) end
	return table.concat(lines, "\n")
end

-- The scripts that grew in both halves of the time between three readings, worst first.
function Memory.Steady(readings: { Reading }): { Growth }
	local growing: { Growth } = {}
	for _, row in rowsOf(readings) do
		if row.isSteady and row.score >= LEAK_BYTES then table.insert(growing, { name = row.path, amount = sizeOf(row, true), weight = row.score }) end
	end
	return growing
end

function Memory.Read(): Reading
	local analysis: any = game:GetService("SceneAnalysisService" :: any)
	return Memory.Join(analysis:GetScriptMemoryAsync(), analysis:GetUnparentedInstancesAsync())
end

-- The report, and whether it failed.
function Memory.Watch(seconds: number): (string, boolean)
	local readings: { Reading } = {}
	-- The one in the middle tells a leak from something loaded once.
	for index = 1, if seconds > 0 then 3 else 1 do
		if index > 1 then Scope.Wait(seconds / 2) end
		local ok: boolean, result: any = pcall(Memory.Read)
		if not ok then return `memory not read: {Failure.Text(result)}`, true end
		table.insert(readings, result)
	end
	return Memory.Describe(readings, seconds), false
end

return Memory
