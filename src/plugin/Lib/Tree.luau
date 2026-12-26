--!strict

-- Everything under an instance as indented text, one line each: what it is, where, how big, and what was set on it.
-- An agent that wants this writes it by hand, property by property, for every class it expects.

local Query = require(script.Parent.Query)

-- What comes back from a call is cut hard past 12,000 characters, so this stops well before it.
local MAX_LINES = 200
local MAX_CHARACTERS = 9_000
local MAX_TEXT = 80
local MAX_DEPTH = 50

-- Said by the line itself, or another way of saying a property that is listed.
local SAID: { [string]: boolean } = {
	Name = true,
	Parent = true,
	Font = true,
	WorldPivot = true,
	Origin = true,
	LocalTransparencyModifier = true,
	DiagonalFieldOfView = true,
	MaxAxisFieldOfView = true,
}
local SAID_OF_PART: { [string]: boolean } = { Position = true, Orientation = true, Rotation = true, Size = true, CFrame = true }

type Node = { instance: any, children: { Instance } }

local namesOf: { [string]: { string } } = {}

-- The properties of a class that a person can set. Without Studio's reflection there are none to list.
local function settable(instance: any): { string }
	local class: string = instance.ClassName
	if namesOf[class] then return namesOf[class] end
	local read: boolean, properties: any = pcall(function(): any
		return (game :: any):GetService("ReflectionService"):GetPropertiesOfClass(class)
	end)
	local names: { string } = {}
	if read then
		local has: { [string]: boolean } = {}
		for _, property in properties do
			has[property.Name] = true
		end
		local isPart: boolean = instance:IsA("BasePart")
		for _, property in properties do
			local name: string, display: any = property.Name, property.Display
			if SAID[name] or (isPart and SAID_OF_PART[name]) or (name == "CFrame" and has.Position) or has[string.match(name, "^World(.+)") or ""] then continue end
			if string.find(name, "^%l") or string.find(name, "Surface$") or string.find(name, " ", 1, true) then continue end
			if display and display.DeprecationMessage and display.DeprecationMessage ~= "" then continue end
			table.insert(names, name)
		end
		table.sort(names)
	end
	namesOf[class] = names
	return names
end

local function number(value: number): string
	local text: string = string.format("%.3f", value)
	text = string.gsub(string.gsub(text, "0+$", ""), "%.$", "")
	return if text == "-0" then "0" else text
end

local function join(...: number): string
	local parts: { string } = {}
	for _, value in { ... } do
		table.insert(parts, number(value))
	end
	return table.concat(parts, ",")
end

local WRITTEN: { [string]: (any) -> string? } = {
	number = number,
	Vector3 = function(v): string return join(v.X, v.Y, v.Z) end,
	Vector2 = function(v): string return join(v.X, v.Y) end,
	UDim = function(u): string return `\{{join(u.Scale, u.Offset)}}` end,
	UDim2 = function(u): string return `\{{join(u.X.Scale, u.X.Offset)}},\{{join(u.Y.Scale, u.Y.Offset)}}` end,
	Color3 = function(c): string return `#{c:ToHex()}` end,
	CFrame = function(c): string
		local x, y, z = c:ToOrientation()
		return `{join(c.X, c.Y, c.Z)} rot {join(math.deg(x), math.deg(y), math.deg(z))}`
	end,
	EnumItem = function(item): string return item.Name end,
	Font = function(font): string return `{string.match(font.Family, "([^/]+)%.json$") or font.Family} {font.Weight.Name}` end,
	Instance = function(instance): string return instance:GetFullName() end,
	Content = function(content): string return if content.Uri then `"{content.Uri}"` else content.SourceType.Name end,
	-- Another property of the same instance says it as a Color3.
	BrickColor = function(): string? return nil end,
	["nil"] = function(): string? return nil end,
}

local function written(value: any): string?
	local write = WRITTEN[typeof(value)]
	if write then return write(value) end
	local text: string = tostring(value)
	if #text > MAX_TEXT then text = `{string.sub(text, 1, MAX_TEXT)}…(+{#text - MAX_TEXT})` end
	return if type(value) == "string" then `"{string.gsub(text, "\n", "\\n")}"` else text
end

local function placed(instance: any): string?
	if instance:IsA("BasePart") then
		local x, y, z = instance.CFrame:ToOrientation()
		local turned: string = join(math.deg(x), math.deg(y), math.deg(z))
		return `at {written(instance.Position)}{if turned == "0,0,0" then "" else ` rot {turned}`} size {written(instance.Size)}`
	elseif instance:IsA("Model") and not instance:IsA("WorldRoot") then
		local frame: CFrame, size: Vector3 = instance:GetBoundingBox()
		return if size.Magnitude == 0 then nil else `at {join(frame.X, frame.Y, frame.Z)} size {written(size)}`
	elseif instance:IsA("GuiObject") then
		return `at {written(instance.AbsolutePosition)} size {written(instance.AbsoluteSize)} px`
	elseif instance:IsA("LuaSourceContainer") then
		return `{Query.CountLines(Query.ReadSource(instance))} lines`
	end
	return nil
end

local function add(words: { string }, values: { [string]: any }, prefix: string)
	local names: { string } = {}
	for name in values do
		if not string.find(name, "^RBX") then table.insert(names, name) end
	end
	table.sort(names)
	for _, name in names do
		local text: string? = written(values[name])
		if text then table.insert(words, `{prefix}{name}={text}`) end
	end
end

local function describe(instance: any): string
	local words: { string } = { if instance.Name == instance.ClassName then instance.Name else `{instance.Name} ({instance.ClassName})` }
	local isPlaced: boolean, place: any = pcall(placed, instance)
	if isPlaced and place then table.insert(words, place) end
	-- One asset can be under three names: ColorMap, Texture and TextureContent.
	local assets: { [string]: boolean } = {}
	for _, name in settable(instance) do
		-- Some can be listed and not read.
		local isRead: boolean, text: any = pcall(function(): string?
			return if instance:IsPropertyModified(name) then written(instance[name]) else nil
		end)
		if not isRead or not text or assets[text] then continue end
		if string.find(text, "^\"rbx") then assets[text] = true end
		table.insert(words, `{name}={text}`)
	end
	if instance:IsA("StyleRule") then add(words, instance:GetProperties(), "") end
	add(words, instance:GetAttributes(), "@")
	for _, tag in instance:GetTags() do
		table.insert(words, `#{tag}`)
	end
	return table.concat(words, " ")
end

-- How deep it can go in as many lines as it may take, one level at the least.
local function reach(roots: { Instance }): number
	local level: { Instance } = roots
	local lines: number = #roots
	for depth = 1, MAX_DEPTH do
		local below: { Instance } = {}
		for _, instance in level do
			for _, child in instance:GetChildren() do
				table.insert(below, child)
			end
		end
		lines += #below
		if #below == 0 or lines > MAX_LINES then return math.max(1, depth - 1) end
		level = below
	end
	return MAX_DEPTH
end

local function list(roots: { Instance }, depth: number, room: number): (string, number, boolean)
	local lines: { string } = {}
	local length: number, unlisted: number, isCut = 0, 0, false
	local last: string?, times: number = nil, 1

	local function put(line: string, canRepeat: boolean)
		if canRepeat and line == last then
			times += 1
			lines[#lines] = `{line} x{times}`
			return
		end
		last, times = if canRepeat then line else nil, 1
		length += #line + 1
		table.insert(lines, line)
	end

	local function walk(instance: Instance, level: number)
		if length > room then
			isCut = true
			unlisted += 1 + #instance:GetDescendants()
			return
		end
		local children: { Instance } = instance:GetChildren()
		local line: string = string.rep(" ", level) .. describe(instance)
		if level >= depth and #children > 0 then
			local count: number = #instance:GetDescendants()
			unlisted += count
			put(`{line} +{count} inside`, true)
			return
		end
		put(line, #children == 0)
		for _, child in children do
			walk(child, level + 1)
		end
	end
	for _, root in roots do
		walk(root, 0)
	end
	return table.concat(lines, "\n"), unlisted, isCut
end

-- `root` is an Instance or several, or nothing for the place. Without a depth it goes as deep as is short enough to read.
return function(root: (Instance | { Instance })?, depth: number?): string
	local roots: { Instance } = if root == nil or root == game then Query.Services() elseif typeof(root) == "Instance" then { root :: Instance } else root :: any
	if type(roots) ~= "table" then error(`tart.Tree takes an Instance, or a list of them, not {typeof(root)}`, 2) end
	local text: string, unlisted: number, isCut: boolean
	if depth then
		text, unlisted = list(roots, depth, math.huge)
	else
		local deepest: number = reach(roots)
		repeat
			text, unlisted, isCut = list(roots, deepest, MAX_CHARACTERS)
			deepest -= 1
		until not isCut or deepest < 1
	end
	if unlisted == 0 then return text end
	return `{text}\n-- {unlisted} more not listed: Tree(one of these), or Tree(root, depth) for all down to a depth`
end
