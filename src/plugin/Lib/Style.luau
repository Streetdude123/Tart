--!strict

-- Two small checks around StyleRule, both of which exist because the engine fails quietly here.
--
-- StyleRule:SetProperties ignores a property name the target class doesn't have. No error, no
-- warning -- the rule just does less than it says, and the usual next move is to go and rewrite
-- the selector, which was never the problem. StyleRule.SelectorError is the same shape of trap in
-- the other direction: the message is there to read, but nothing makes you read it.

local CollectionService = game:GetService("CollectionService")

local Drawn = require(script.Parent.Parent.Exec.Drawn)

local TOKEN_HOPS = 8

local Style = {}

-- The part of a selector that is about the instance itself: "Frame.Card#Shop:Hover".
export type Compound = {
	className: string?,
	tags: { string },
	name: string?,
	-- It only holds now and then, for a state (`:Hover`) or a query (`@Wide`).
	isConditional: boolean,
}

-- One selector of one rule, with what it nests in and each side of a comma apart.
export type Selected = {
	rule: StyleRule,
	sheet: StyleSheet,
	selector: string,
	compound: Compound,
	-- The phantom it makes ("UICorner", or "UIStroke #Outer" for one with a name) instead of styling the instance itself.
	phantom: string?,
}

-- Instance.new is the only honest way to ask "does this class have this property". A probe costs
-- one instance that's thrown away immediately, and the answer is exact.
local function probe(className: string): (Instance?, string?)
	local ok, instance = pcall(Instance.new, className)
	if not ok then
		return nil,
			`can't check against "{className}" -- either it isn't a class or it isn't creatable, `
				.. "which is the case for abstract ones like GuiObject"
	end
	return instance, nil
end

-- Returns the property names the class doesn't have. Empty means everything would land.
function Style.Check(className: string, properties: { [string]: any }): ({ string }, string?)
	local instance, problem = probe(className)
	if not instance then
		return {}, problem
	end

	local missing = {}
	for name in properties do
		if not pcall(function()
			return (instance :: any)[name]
		end) then
			table.insert(missing, name)
		end
	end
	instance:Destroy()

	table.sort(missing)
	return missing, nil
end

-- Checks first, then applies. Returns the names it refused to set, so a typo shows up as a list
-- rather than as a rule that mysteriously does nothing.
function Style.Apply(rule: StyleRule, className: string, properties: { [string]: any }): ({ string }, string?)
	local missing, problem = Style.Check(className, properties)
	if problem then
		return {}, problem
	end

	local wanted = {}
	for name, value in properties do
		if not table.find(missing, name) then
			wanted[name] = value
		end
	end
	rule:SetProperties(wanted)
	return missing, nil
end

-- Sets a selector and hands back whatever the engine made of it. An empty return means it parsed.
function Style.Selector(rule: StyleRule, selector: string): string?
	rule.Selector = selector
	-- Studio reads a selector only with the next drawn frame, and until then the error is still the old selector's.
	if not rule:IsDescendantOf(game) then return "not read yet: Studio reads a selector only once the rule's sheet is in the DataModel" end
	if not Drawn.Frames() then return "not read yet: Studio reads a selector with the next frame it draws, and it drew none" end
	local complaint = rule.SelectorError
	return if complaint ~= "" then complaint else nil
end

-- A styled value never shows up in a plain property read: `frame.BackgroundColor3` keeps saying
-- the default while the rule renders fine. GetStyled is the read that sees the rules, and this
-- is the same thing for several properties at once. A name the class doesn't have comes back
-- as the error string instead of a value.
function Style.Read(instance: Instance, names: { string }): { [string]: any }
	local out = {}
	for _, name in names do
		local ok, value = pcall(function()
			return (instance :: any):GetStyled(name)
		end)
		out[name] = if ok then value else `no property "{name}"`
	end
	return out
end

-- Sorts rules or derives, given in their order in the tree, the weakest first: the higher Priority wins, then the later one.
local function rank(given: { any })
	local orderOf: { [any]: number } = {}
	for index, one in given do
		orderOf[one] = index
	end
	table.sort(given, function(a, b)
		if a.Priority ~= b.Priority then return a.Priority < b.Priority end
		return orderOf[a] < orderOf[b]
	end)
end

-- A sheet and what it derives from, the strongest first: a sheet nearer in the chain beats one further along, and a
-- rule's own Priority never lifts it over a stronger sheet.
local function chainOf(sheet: StyleSheet): { StyleSheet }
	local out: { StyleSheet } = { sheet }
	local at = 1
	while at <= #out do
		local derives: { StyleDerive } = {}
		for _, child in out[at]:GetChildren() do
			if child:IsA("StyleDerive") then table.insert(derives, child) end
		end
		rank(derives)
		for index = #derives, 1, -1 do
			local from = derives[index].StyleSheet
			if from and not table.find(out, from) then table.insert(out, from) end
		end
		at += 1
	end
	return out
end

-- The sheets that style the instance, the strongest first. Only the nearest link counts, and the first under one parent.
function Style.Sheets(instance: Instance): { StyleSheet }
	local node: Instance? = instance
	while node do
		local link = node:FindFirstChildOfClass("StyleLink")
		local sheet = link and link.StyleSheet
		if sheet then return chainOf(sheet) end
		node = node.Parent
	end
	return {}
end

local function readSelector(rule: StyleRule, sheet: StyleSheet, selector: string): Selected
	local base, phantom = string.match(selector, "^(.-)%s*::%s*(%w.*)$")
	local own = string.match(base or selector, "([^>]*)$") :: string
	local plain, conditions = string.gsub(own, "[:@][%w_]+", "")
	local className: string? = nil
	-- Two class names are an error to Studio, but the rule then still styles the last one.
	for word in string.gmatch(` {plain}`, "%s(%a%w*)") do
		className = word
	end
	local compound: Compound = {
		className = className,
		tags = {},
		name = string.match(plain, "#([%w_%-]+)"),
		isConditional = conditions > 0,
	}
	for tag in string.gmatch(plain, "%.([%w_%-]+)") do
		table.insert(compound.tags, tag)
	end
	return { rule = rule, sheet = sheet, selector = selector, compound = compound, phantom = phantom }
end

-- The rules right under a sheet or a rule, the weakest first.
local function rulesUnder(parent: Instance): { StyleRule }
	local rules: { StyleRule } = {}
	local function gather(from: Instance)
		for _, child in from:GetChildren() do
			if child:IsA("StyleRule") then
				table.insert(rules, child)
			else
				gather(child)
			end
		end
	end
	gather(parent)
	rank(rules)
	return rules
end

-- Every selector in the sheets, the weakest first, for sheets given the strongest first. A rule inside a rule adds to
-- the outer one's selector and beats it, and its Priority counts only among the rules beside it.
function Style.Rules(sheets: { StyleSheet }): { Selected }
	local out: { Selected } = {}
	local function walk(sheet: StyleSheet, parent: Instance, outer: { string })
		for _, rule in rulesUnder(parent) do
			local full: { string } = {}
			for _, own in string.split(rule.Selector, ",") do
				own = string.match(own, "^%s*(.-)%s*$") :: string
				for _, before in outer do
					-- A space keeps names apart and asks nothing of ancestors: only `>` and `>>` do.
					local gap = if before ~= "" and string.find(own, "^[%w>]") then " " else ""
					table.insert(full, `{before}{gap}{own}`)
				end
			end
			for _, selector in full do
				table.insert(out, readSelector(rule, sheet, selector))
			end
			walk(sheet, rule, full)
		end
	end
	for index = #sheets, 1, -1 do
		walk(sheets[index], sheets[index], { "" })
	end
	return out
end

-- A property each class always has, to ask for when the question is whether there is one.
local PROBES: { [string]: string } = { UICorner = "CornerRadius" }

-- The named phantoms that rules make under a root. Studio finds one only by its whole selector, so they are listed.
function Style.NamedPhantoms(root: Instance): { string }
	local sheets, seen = Style.Sheets(root), {}
	for _, link in root:GetDescendants() do
		if not link:IsA("StyleLink") then continue end
		for _, sheet in Style.Sheets(link.Parent :: Instance) do
			if not table.find(sheets, sheet) then table.insert(sheets, sheet) end
		end
	end
	local out: { string } = {}
	for _, selected in Style.Rules(sheets) do
		local phantom = selected.phantom
		if not phantom or not string.find(phantom, "#", 1, true) or seen[phantom] then continue end
		seen[phantom] = true
		table.insert(out, phantom)
	end
	return out
end

-- The modifiers of one class that are at work on an instance, each as a function that reads a property of it: those
-- that are its children, then those that rules make. Studio raises for a phantom that isn't there.
function Style.Modifiers(instance: Instance, className: string, named: { string }): { (property: string) -> any }
	local found: { (property: string) -> any } = {}
	local function add(target: any, phantom: string?)
		local function read(property: string): any
			return target:GetStyled(property, phantom)
		end
		local isThere, value = pcall(read, PROBES[className] or "Enabled")
		if isThere and value ~= false then table.insert(found, read) end
	end
	for _, child in instance:GetChildren() do
		if child:IsA(className) then add(child, nil) end
	end
	add(instance, `::{className}`)
	for _, phantom in named do
		if string.match(phantom, "^%w+") == className then add(instance, `::{phantom}`) end
	end
	return found
end

-- Whether the instance has the class, tags and name a selector asks for. What it says about ancestors isn't checked.
function Style.Fits(compound: Compound, instance: Instance): boolean
	if compound.className and not instance:IsA(compound.className) then return false end
	if compound.name and instance.Name ~= compound.name then return false end
	for _, tag in compound.tags do
		if not CollectionService:HasTag(instance, tag) then return false end
	end
	return true
end

-- What a "$Token" in a rule of this sheet stands for, which can be another token. Each is looked up from the rule's own
-- sheet along what that derives from, never in a sheet that derives from it. Nil when none of them has it.
function Style.Resolve(value: any, sheet: StyleSheet): any
	local sheets: { StyleSheet }? = nil
	for _ = 1, TOKEN_HOPS do
		if type(value) ~= "string" or string.sub(value, 1, 1) ~= "$" then return value end
		local chain = sheets or chainOf(sheet)
		sheets = chain
		local name: string = string.sub(value, 2)
		value = nil
		for _, from in chain do
			value = from:GetAttribute(name)
			if value ~= nil then break end
		end
	end
	return nil
end

return Style
