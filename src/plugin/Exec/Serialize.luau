--!strict
--!optimize 2

-- Renders an arbitrary Luau value as readable text, so a snippet can `return` anything and the
-- other end sees it instead of "table: 0x55f1c0". Roblox datatypes come back as the constructor
-- you would type to rebuild them; Instances as their class and full path.
--
-- The caps are the point as much as the formatting: `return workspace` should cost a few lines,
-- not the whole place over the socket.

local MAX_DEPTH = 5
local MAX_ELEMENTS = 60
local MAX_STRING = 400
-- Across the whole value: tables that all refer to each other are few, and the ways through them are not.
local MAX_ENTRIES = 20_000
local INDENT = "  "

local ROWS = {
	minRows = 6;
	minFilledShare = 0.5; -- sparser than this reads better as plain tables
	maxListItems = 16;
}

-- Dotted paths that repeat across the whole result are named once (P1 = "...") and reused.
local PATHS = {
	maxNames = 4;
	minPrefixLength = 12;
	minUses = 3;
	minSavedChars = 40;
	maxScanned = 4000; -- caps the pre-pass on a huge return
	referenceCost = 4; -- `P1..` stands in for the prefix
	legendCost = 14; -- `local P1 = ""` plus its newline
}

-- What a walk may still visit.
type Budget = { entries: number }

type PathLegend = {
	prefixes: { string },
	names: { [string]: string },
}

local Serialize = {}

local float32: buffer = buffer.create(4)

local function toFloat32(value: number): number
	buffer.writef32(float32, 0, value)
	return buffer.readf32(float32, 0)
end

-- The shortest text that reads back as the same number. Engine properties are 32-bit floats, so 0.3 arrives as
-- 0.30000001192092896 and goes out as what was typed.
local function num(value: number): string
	if value % 1 == 0 and math.abs(value) < 1e15 then
		return string.format("%d", value)
	end
	if toFloat32(value) == value then
		for digits: number = 1, 9 do
			local short: string = string.format(`%.{digits}g`, value)
			if toFloat32(tonumber(short) :: number) == value then return short end
		end
	end
	return tostring(value)
end

local function isContinuation(byte: number?): boolean
	return byte ~= nil and byte >= 0x80 and byte < 0xC0
end

-- At most `maxBytes` of `text` from `from`, moved off the middle of a character at either end.
function Serialize.Clip(text: string, maxBytes: number, from: number?): string
	local first: number = from or 1
	local last: number = first + maxBytes - 1
	for _ = 1, 3 do
		if first > 1 and isContinuation(string.byte(text, first)) then first += 1 end
		if isContinuation(string.byte(text, last + 1)) then last -= 1 end
	end
	return string.sub(text, first, last)
end

-- `text` with each byte that isn't UTF-8 written as Luau would escape it.
local function escapeBytes(text: string): string
	if utf8.len(text) then return text end
	local pieces: { string } = {}
	local from: number = 1
	while from <= #text do
		local length: number?, badAt: number? = utf8.len(text, from)
		if length then break end
		table.insert(pieces, string.sub(text, from, badAt :: number - 1))
		table.insert(pieces, string.format("\\%d", string.byte(text, badAt :: number)))
		from = badAt :: number + 1
	end
	table.insert(pieces, string.sub(text, from))
	return table.concat(pieces)
end

-- A copy of a message with every string made UTF-8, which is all JSON can carry.
function Serialize.Encodable(value: any, copies: { [any]: any }?): any
	if type(value) == "string" then return escapeBytes(value) end
	if type(value) ~= "table" then return value end
	local known: { [any]: any } = copies or {}
	if known[value] then return known[value] end
	local copy: { [any]: any } = {}
	known[value] = copy
	for key: any, item: any in value do
		copy[Serialize.Encodable(key, known)] = Serialize.Encodable(item, known)
	end
	return copy
end

local function quote(text: string): string
	local clipped = text
	if #text > MAX_STRING then
		local kept: string = Serialize.Clip(text, MAX_STRING)
		clipped = `{kept}... (+{#text - #kept} more)`
	end
	if not string.find(clipped, "\n", 1, true) then
		return string.format("%q", clipped)
	end
	-- %q ends every line of source with a backslash; a long bracket shows it verbatim
	local equalsSigns = ""
	while string.find(clipped, `]{equalsSigns}]`, 1, true) do
		equalsSigns ..= "="
	end
	return `[{equalsSigns}[\n{clipped}]{equalsSigns}]`
end

local RENDERERS: { [string]: (any) -> string } = {
	Vector3 = function(v): string
		return `Vector3.new({num(v.X)}, {num(v.Y)}, {num(v.Z)})`
	end,
	Vector2 = function(v): string
		return `Vector2.new({num(v.X)}, {num(v.Y)})`
	end,
	Color3 = function(c): string
		return `Color3.new({num(c.R)}, {num(c.G)}, {num(c.B)})`
	end,
	UDim = function(u): string
		return `UDim.new({num(u.Scale)}, {num(u.Offset)})`
	end,
	UDim2 = function(u): string
		return `UDim2.new({num(u.X.Scale)}, {num(u.X.Offset)}, {num(u.Y.Scale)}, {num(u.Y.Offset)})`
	end,
	Rect = function(r): string
		return `Rect.new({num(r.Min.X)}, {num(r.Min.Y)}, {num(r.Max.X)}, {num(r.Max.Y)})`
	end,
	NumberRange = function(r): string
		return `NumberRange.new({num(r.Min)}, {num(r.Max)})`
	end,
	BrickColor = function(b): string
		return `BrickColor.new("{b.Name}")`
	end,
	CFrame = function(c): string
		local position = c.Position
		local rx, ry, rz = c:ToEulerAnglesXYZ()
		local origin = `CFrame.new({num(position.X)}, {num(position.Y)}, {num(position.Z)})`
		if rx == 0 and ry == 0 and rz == 0 then
			return origin
		end
		return `{origin} * CFrame.Angles({num(rx)}, {num(ry)}, {num(rz)})`
	end,
	EnumItem = function(item): string
		return tostring(item)
	end,
	Enum = function(enum): string
		return `Enum.{tostring(enum)}`
	end,
	buffer = function(b): string
		return `<buffer, {buffer.len(b)} bytes>`
	end,
}

local function isIdentifier(key: any): boolean
	return type(key) == "string" and string.match(key, "^[%a_][%w_]*$") ~= nil
end

local function isPathCandidate(text: string): boolean
	return #text <= MAX_STRING and string.find(text, ".", 1, true) ~= nil and not string.find(text, "\n", 1, true)
end

-- Mirrors render's walk and caps, so every name the legend picks is used in what gets printed.
local function collectPaths(value: any, depth: number, open: { [any]: boolean }, found: { string }, budget: Budget)
	if #found >= PATHS.maxScanned then return end
	local kind: string = typeof(value)
	if kind == "string" then
		if isPathCandidate(value) then table.insert(found, value) end
		return
	end
	if kind == "Instance" then
		table.insert(found, value:GetFullName())
		return
	end
	if kind ~= "table" or open[value] or depth >= MAX_DEPTH then return end
	open[value] = true

	local arrayLength: number = #value
	local visitedCount: number = 0
	for index: number = 1, arrayLength do
		visitedCount += 1
		if visitedCount > MAX_ELEMENTS or budget.entries <= 0 then break end
		budget.entries -= 1
		collectPaths(value[index], depth + 1, open, found, budget)
	end
	for key: any, item: any in value do
		if type(key) == "number" and key % 1 == 0 and key >= 1 and key <= arrayLength then continue end
		visitedCount += 1
		if visitedCount > MAX_ELEMENTS or budget.entries <= 0 then break end
		budget.entries -= 1
		collectPaths(key, depth + 1, open, found, budget)
		collectPaths(item, depth + 1, open, found, budget)
	end
	open[value] = nil
end

local function countPrefixes(found: { string }, covered: { [number]: boolean }): { [string]: number }
	local usesByPrefix: { [string]: number } = {}
	for index: number, text: string in found do
		if covered[index] then continue end
		local searchFrom: number = PATHS.minPrefixLength
		while true do
			local dotAt: number? = string.find(text, ".", searchFrom, true)
			if not dotAt or dotAt >= #text then break end
			local prefix: string = string.sub(text, 1, dotAt)
			usesByPrefix[prefix] = (usesByPrefix[prefix] or 0) + 1
			searchFrom = dotAt + 1
		end
	end
	return usesByPrefix
end

-- Greedy by characters saved; prefix order breaks ties so the same value always prints the same.
local function chooseLegend(found: { string }): PathLegend?
	local legend: PathLegend = { prefixes = {}, names = {} }
	local covered: { [number]: boolean } = {}

	for nameIndex: number = 1, PATHS.maxNames do
		local bestPrefix: string? = nil
		local bestSaved: number = PATHS.minSavedChars - 1
		for prefix: string, uses: number in countPrefixes(found, covered) do
			if uses < PATHS.minUses then continue end
			local saved: number = uses * (#prefix - PATHS.referenceCost) - (#prefix + PATHS.legendCost)
			local beatsBest: boolean = saved > bestSaved or (saved == bestSaved and bestPrefix ~= nil and prefix < bestPrefix)
			if not beatsBest then continue end
			bestPrefix = prefix
			bestSaved = saved
		end
		if not bestPrefix then break end

		legend.names[bestPrefix] = `P{nameIndex}`
		table.insert(legend.prefixes, bestPrefix)
		for index: number, text: string in found do
			if string.sub(text, 1, #bestPrefix) == bestPrefix then covered[index] = true end
		end
	end
	if #legend.prefixes == 0 then return nil end
	return legend
end

-- Returns the legend name and the rest of the path, or nil when no prefix applies.
local function shortenPath(text: string, legend: PathLegend?): (string?, string)
	if not legend or not isPathCandidate(text) then return nil, text end
	local longestPrefix: string? = nil
	for _, prefix: string in legend.prefixes do
		if #text <= #prefix or string.sub(text, 1, #prefix) ~= prefix then continue end
		if longestPrefix and #longestPrefix >= #prefix then continue end
		longestPrefix = prefix
	end
	if not longestPrefix then return nil, text end
	return legend.names[longestPrefix], string.sub(text, #longestPrefix + 1)
end

local function renderLeaf(value: any, legend: PathLegend?): string
	local kind: string = typeof(value)
	if kind == "string" then
		local name: string?, rest: string = shortenPath(value, legend)
		return if name then `{name}..{quote(rest)}` else quote(value)
	end
	if kind == "number" then
		return num(value)
	end
	if kind == "boolean" or kind == "nil" then
		return tostring(value)
	end
	if kind == "Instance" then
		local name: string?, rest: string = shortenPath(value:GetFullName(), legend)
		local pathText: string = if name then `{name}..{rest}` else rest
		return `<{value.ClassName} {pathText}>`
	end
	local renderer = RENDERERS[kind]
	return if renderer then renderer(value) else `<{kind} {tostring(value)}>`
end

-- A cell stays on one line: a scalar, a datatype, or a short flat list of those.
local function fitsInCell(value: any, allowList: boolean): boolean
	local kind: string = typeof(value)
	if kind == "string" then
		return #value <= MAX_STRING and not string.find(value, "\n", 1, true)
	end
	if kind ~= "table" then return true end
	if not allowList or getmetatable(value) then return false end

	local itemCount: number = #value
	if itemCount > ROWS.maxListItems then return false end
	local seenCount: number = 0
	for key: any, item: any in value do
		seenCount += 1
		if type(key) ~= "number" or key < 1 or key > itemCount or key % 1 ~= 0 then return false end
		if not fitsInCell(item, false) then return false end
	end
	return seenCount == itemCount
end

local function renderCell(value: any, legend: PathLegend?): string
	if type(value) ~= "table" then
		return renderLeaf(value, legend)
	end
	local items: { string } = {}
	for index: number, item: any in value do
		items[index] = renderLeaf(item, legend)
	end
	return `\{{table.concat(items, ", ")}\}`
end

-- Columns are the union of every row's keys, so a field some rows leave out shows as nil.
local function renderRows(rows: { any }, depth: number, legend: PathLegend?, budget: Budget): string?
	if getmetatable(rows :: any) then return nil end
	local rowCount: number = #rows
	if rowCount < ROWS.minRows or rowCount > MAX_ELEMENTS or depth + 1 >= MAX_DEPTH then return nil end

	local columns: { string | number } = {}
	local isColumn: { [any]: boolean } = {}
	local seenRows: number = 0
	local filledCells: number = 0

	for index: any, row: any in rows do
		seenRows += 1
		if type(index) ~= "number" or index < 1 or index > rowCount or index % 1 ~= 0 then return nil end
		if type(row) ~= "table" or getmetatable(row) then return nil end

		for key: any, value: any in row do
			filledCells += 1
			if not isColumn[key] then
				local isPositional: boolean = type(key) == "number" and key >= 1 and key % 1 == 0
				if not isPositional and not isIdentifier(key) then return nil end
				if #columns > 0 and type(columns[1]) ~= type(key) then return nil end
				if #columns >= MAX_ELEMENTS then return nil end
				isColumn[key] = true
				table.insert(columns, key)
			end
			if not fitsInCell(value, true) then return nil end
		end
	end
	if seenRows ~= rowCount or #columns < 2 then return nil end
	if filledCells < rowCount * #columns * ROWS.minFilledShare then return nil end

	budget.entries -= rowCount + filledCells
	table.sort(columns)
	local pad: string = string.rep(INDENT, depth)
	local lines: { string } = {}
	local header: string = table.concat(columns, ", ")
	table.insert(lines, `rows({header}) \{`)
	local cells: { string } = {}
	for index: number = 1, rowCount do
		local row: any = rows[index]
		for columnIndex: number, key: string | number in columns do
			cells[columnIndex] = renderCell(row[key], legend)
		end
		local values: string = table.concat(cells, ", ")
		table.insert(lines, `\n{pad}{INDENT}{values}`)
	end
	table.insert(lines, `\n{pad}\}`)
	return table.concat(lines)
end

local function render(value: any, depth: number, open: { [any]: boolean }, legend: PathLegend?, budget: Budget): string
	if type(value) ~= "table" then
		return renderLeaf(value, legend)
	end

	-- `open` holds the tables on the path to here, not every table already seen -- the same table
	-- twice in a list is fine to print twice, only a loop is a problem.
	if open[value] then
		return "<cycle>"
	end
	if depth >= MAX_DEPTH then
		return "<table, too deep>"
	end
	local compact: string? = renderRows(value, depth, legend, budget)
	if compact then return compact end
	open[value] = true

	local lines = {}
	local pad = string.rep(INDENT, depth + 1)
	local arrayLength = #value

	for index = 1, arrayLength do
		if #lines >= MAX_ELEMENTS or budget.entries <= 0 then
			break
		end
		budget.entries -= 1
		table.insert(lines, `{pad}{render(value[index], depth + 1, open, legend, budget)},`)
	end
	for key, item in value do
		if type(key) == "number" and key % 1 == 0 and key >= 1 and key <= arrayLength then
			continue
		end
		if #lines >= MAX_ELEMENTS or budget.entries <= 0 then
			break
		end
		budget.entries -= 1
		local name = if isIdentifier(key) then key else `[{render(key, depth + 1, open, legend, budget)}]`
		table.insert(lines, `{pad}{name} = {render(item, depth + 1, open, legend, budget)},`)
	end
	open[value] = nil

	local total = 0
	for _ in value do total += 1 end
	if total == 0 then
		return "{}"
	end
	if total > #lines then
		table.insert(lines, `{pad}-- {total - #lines} more entries not shown`)
	end
	return "{\n" .. table.concat(lines, "\n") .. "\n" .. string.rep(INDENT, depth) .. "}"
end

-- Data is for a script to compute on, so it is whole or refused. These only stop a value that would hang Studio:
-- how much text fits in a message is the bridge's to say.
local JSON_MAX_DEPTH = 100
local JSON_MAX_ENTRIES = 1_000_000

local function jsonNumber(value: number): any
	if value ~= value then return "NaN" end
	if value == math.huge then return "inf" end
	if value == -math.huge then return "-inf" end
	return value
end

-- Bytes are named by their count: spelled out they would cost four characters each.
local function jsonString(value: string): string
	return if utf8.len(value) then value else `<{#value} bytes, not UTF-8>`
end

-- JSON keys are strings, so 1 and "1" would be one key and the second would replace the first.
local function freeKey(taken: { [any]: any }, key: any): string
	local name: string = escapeBytes(tostring(key))
	while taken[name] ~= nil do
		name ..= "'"
	end
	return name
end

local function toJson(value: any, depth: number, open: { [any]: boolean }, budget: Budget): any
	local kind: string = typeof(value)
	if kind == "nil" or kind == "boolean" then
		return value
	end
	if kind == "string" then
		return jsonString(value)
	end
	if kind == "number" then
		return jsonNumber(value)
	end
	if kind == "Instance" then
		return { path = value:GetFullName(), ClassName = value.ClassName }
	end
	if kind == "Vector3" then
		return { jsonNumber(value.X), jsonNumber(value.Y), jsonNumber(value.Z) }
	end
	if kind == "Vector2" then
		return { jsonNumber(value.X), jsonNumber(value.Y) }
	end
	if kind == "Color3" then
		return { jsonNumber(value.R), jsonNumber(value.G), jsonNumber(value.B) }
	end
	if kind == "CFrame" then
		local p = value.Position
		local rx, ry, rz = value:ToEulerAnglesXYZ()
		return { jsonNumber(p.X), jsonNumber(p.Y), jsonNumber(p.Z), jsonNumber(rx), jsonNumber(ry), jsonNumber(rz) }
	end
	if kind == "UDim2" then
		return { jsonNumber(value.X.Scale), jsonNumber(value.X.Offset), jsonNumber(value.Y.Scale), jsonNumber(value.Y.Offset) }
	end
	if kind == "UDim" then
		return { jsonNumber(value.Scale), jsonNumber(value.Offset) }
	end
	if kind == "EnumItem" or kind == "Enum" then
		return tostring(value)
	end
	if kind == "buffer" then
		return RENDERERS.buffer(value)
	end
	if kind ~= "table" then
		return `<{kind} {tostring(value)}>`
	end

	if open[value] then
		return "<cycle>"
	end
	if depth >= JSON_MAX_DEPTH then
		error(`the returned value nests more than {JSON_MAX_DEPTH} tables deep; return a flatter one`, 0)
	end
	open[value] = true

	-- Detect pure array vs dictionary so JSON stays clean and never produces mixed-key tables.
	local arrayLen: number = #value
	local totalKeys: number = 0
	local isPureArray: boolean = true
	for key: any in value do
		totalKeys += 1
		if type(key) ~= "number" or key % 1 ~= 0 or key < 1 or key > arrayLen then
			isPureArray = false
		end
	end
	if totalKeys ~= arrayLen then
		isPureArray = false
	end
	budget.entries -= totalKeys
	if budget.entries < 0 then
		error(`the returned value holds more than {JSON_MAX_ENTRIES} entries; filter it in the snippet and return fewer`, 0)
	end

	local out: { [any]: any } = if isPureArray then table.create(arrayLen) else {}
	for key: any, item: any in value do
		out[if isPureArray then key else freeKey(out, key)] = toJson(item, depth + 1, open, budget)
	end

	open[value] = nil
	return out
end

-- Converts any Luau value into a JSON-safe tree (Instances -> {path, ClassName}, datatypes -> arrays,
-- NaN/inf -> strings, cycles -> "<cycle>") for structured code-mode returns. Throws for a value too big to convert.
function Serialize.ToJsonValue(value: any): any
	return toJson(value, 0, {}, { entries = JSON_MAX_ENTRIES })
end

function Serialize.Render(value: any): string
	local found: { string } = {}
	collectPaths(value, 0, {}, found, { entries = MAX_ENTRIES })
	local legend: PathLegend? = chooseLegend(found)
	if not legend then
		return render(value, 0, {}, nil, { entries = MAX_ENTRIES })
	end

	local lines: { string } = {}
	for _, prefix: string in legend.prefixes do
		table.insert(lines, `local {legend.names[prefix]} = {quote(prefix)}`)
	end
	table.insert(lines, render(value, 0, {}, legend, { entries = MAX_ENTRIES }))
	return table.concat(lines, "\n")
end

return Serialize
