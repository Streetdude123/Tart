-- One screen with one linked sheet, read as each question asks. ARGS.ask names the question.
local StarterGui = game:GetService("StarterGui")
local before = StarterGui:FindFirstChild("LiveStyles")
if before then before:Destroy() end
local gui = Instance.new("ScreenGui")
gui.Name = "LiveStyles"
local leave = tart.OnEnd(gui)
local sheet = Instance.new("StyleSheet")
sheet.Parent = gui

local function rule(parent: any, selector: string, properties: { [string]: any }, priority: number?): any
	local made: any = Instance.new("StyleRule")
	made.Selector = selector
	made.Priority = priority or 0
	made:SetProperties(properties)
	made.Parent = parent
	return made
end
local function element(className: string, parent: any, ...: string): any
	local made: any = Instance.new(className)
	made.Size = UDim2.fromOffset(100, 100)
	for _, tag in { ... } do
		made:AddTag(tag)
	end
	made.Parent = parent
	return made
end
local function link()
	local styleLink = Instance.new("StyleLink")
	styleLink.StyleSheet = sheet
	styleLink.Parent = gui
	gui.Parent = StarterGui
end
local function settle()
	link()
	assert(tart.Drawn(3), "Studio drew nothing")
end
local function read(instance: any, property: string, phantom: string?): string
	local ok, value = pcall(function() return instance:GetStyled(property, phantom) end)
	return if ok then tostring(value) else `raised {value}`
end

local questions: { [string]: () -> any } = {}

function questions.unset()
	local made = rule(sheet, "Frame", { Rotation = 7 })
	local ok, value = pcall(function() return made:GetProperty("BackgroundTransparency") end)
	return { ok = ok, value = tostring(value), set = tostring(made:GetProperty("Rotation")) }
end

function questions.nested()
	local card = rule(sheet, "Frame.LiveCard", {})
	rule(card, "::UICorner", { CornerRadius = UDim.new(0, 11) })
	rule(card, ".LiveOn", { Rotation = 12 })
	rule(card, "> TextLabel", { Rotation = 13 })
	rule(card, ">> TextButton", { Rotation = 14 })
	rule(rule(sheet, ".LiveNarrow", {}), "TextButton", { Rotation = 19 })
	rule(sheet, "Frame.LiveLeft, Frame.LiveRight", { Rotation = 15 })
	rule(rule(sheet, "Frame.LiveUp, Frame.LiveDown", {}), ".LiveOn", { Rotation = 16 })
	rule(sheet, ".LiveStrong", { Rotation = 17 }, 5)
	rule(sheet, ".LiveStrong", { Rotation = 18 }, 1)
	local plain, on = element("Frame", gui, "LiveCard"), element("Frame", gui, "LiveCard", "LiveOn")
	local label, button = element("TextLabel", plain), element("TextButton", element("Frame", plain))
	local left, right = element("Frame", gui, "LiveLeft"), element("Frame", gui, "LiveRight")
	local narrow = element("TextButton", gui, "LiveNarrow")
	local under = element("TextButton", element("Frame", gui, "LiveNarrow"))
	local down, strong = element("Frame", gui, "LiveDown", "LiveOn"), element("Frame", gui, "LiveStrong")
	settle()
	return {
		phantom = read(plain, "CornerRadius", "::UICorner"), tag = read(on, "Rotation"), child = read(label, "Rotation"),
		class = read(button, "Rotation"), left = read(left, "Rotation"), right = read(right, "Rotation"),
		narrow = read(narrow, "Rotation"), under = read(under, "Rotation"), listed = read(down, "Rotation"), strong = read(strong, "Rotation"),
	}
end

function questions.phantom()
	rule(sheet, ".LiveCorner::UICorner", { CornerRadius = UDim.new(0, 9) })
	rule(sheet, ".LiveStroke::UIStroke", { Thickness = 3 })
	rule(sheet, ".LiveStroke::UIStroke", { Enabled = false }, 2)
	rule(sheet, ".LiveNamed::UIStroke #Outer", { Thickness = 4 })
	rule(sheet, ".LiveGradient::UIGradient", { Rotation = 45 })
	rule(sheet, ".LiveShadow::UIShadow", { Transparency = 0.5 })
	local corner, stroke, named = element("Frame", gui, "LiveCorner"), element("Frame", gui, "LiveStroke"), element("Frame", gui, "LiveNamed")
	local gradient, shadow, bare = element("Frame", gui, "LiveGradient"), element("Frame", gui, "LiveShadow"), element("Frame", gui)
	settle()
	return {
		corner = read(corner, "CornerRadius", "::UICorner"), off = read(stroke, "Enabled", "::UIStroke"), named = read(named, "Thickness", "::UIStroke #Outer"),
		gradient = read(gradient, "Enabled", "::UIGradient"), shadow = read(shadow, "Enabled", "::UIShadow"),
		missingCorner = read(bare, "CornerRadius", "::UICorner"), missingStroke = read(bare, "Enabled", "::UIStroke"),
		plain = read(bare, "Rotation", nil),
	}
end

function questions.tokens()
	sheet:SetAttribute("LiveBase", 21)
	sheet:SetAttribute("LiveAlias", "$LiveBase")
	rule(sheet, ".LiveOne", { Rotation = "$LiveBase" })
	local made = rule(sheet, ".LiveTwo", { Rotation = "$LiveAlias" })
	local one, two = element("Frame", gui, "LiveOne"), element("Frame", gui, "LiveTwo")
	settle()
	return { one = read(one, "Rotation"), two = read(two, "Rotation"), stored = tostring(made:GetProperty("Rotation")) }
end

function questions.soon()
	rule(sheet, ".LiveSoon", { Rotation = 31 })
	rule(sheet, ".LiveSoon::UICorner", { CornerRadius = UDim.new(0, 8) })
	local frame = element("Frame", gui, "LiveSoon")
	local startedAt = os.clock()
	link()
	tart.Drawn()
	return { ms = (os.clock() - startedAt) * 1000, value = read(frame, "Rotation"), corner = read(frame, "CornerRadius", "::UICorner") }
end

-- Which of several sheets and rules has the say, and whether tart.Style names the same one as Studio does.
function questions.sheets()
	local function sheetOf(name: string, tokens: { [string]: any }?): any
		local made = Instance.new("StyleSheet")
		made.Name = name
		for token, value in tokens or {} do
			made:SetAttribute(token, value)
		end
		made.Parent = gui
		return made
	end
	local function derive(from: any, to: any, priority: number?)
		local made: any = Instance.new("StyleDerive")
		made.StyleSheet = to
		made.Priority = priority or 0
		made.Parent = from
	end
	local function box(...: any): any
		local made = element("Frame", gui)
		for _, to in { ... } do
			local styleLink = Instance.new("StyleLink")
			styleLink.StyleSheet = if to == "none" then nil else to
			styleLink.Parent = made
		end
		return made
	end
	local elements: { [string]: any } = {}
	-- One element with a tag of its own, and the rules that fight over it: { sheet or rule, Rotation, priority }.
	local function fight(name: string, parent: any, ...: any)
		for _, side in { ... } do
			rule(side[1], `.Live_{name}`, { Rotation = side[2] }, side[3])
		end
		elements[name] = element("Frame", parent, `Live_{name}`)
	end

	local base = sheetOf("Base", { LiveOver = 2, LiveBase = 3, LiveBoth = 5, LiveHop = "$LiveOver" })
	local second = sheetOf("Second", { LiveBoth = 4, LiveNear = 1, LiveBeside = 8 })
	local deep, deeper = sheetOf("Deep", { LiveNear = 2 }), sheetOf("Deeper")
	sheet:SetAttribute("LiveOver", 1)
	sheet:SetAttribute("LiveOuter", 7)
	derive(sheet, second)
	derive(sheet, base)
	derive(base, deep)
	derive(second, deeper)
	fight("own", gui, { sheet, 1, 0 }, { base, 2, 9 })
	fight("later", gui, { second, 1, 9 }, { base, 2, 0 })
	fight("nearer", gui, { second, 1, 0 }, { deep, 2, 9 })
	fight("level", gui, { deeper, 1, 9 }, { deep, 2, 0 })
	fight("tie", gui, { sheet, 1 }, { sheet, 2 })
	fight("tokenOver", gui, { base, "$LiveOver" })
	fight("tokenHop", gui, { sheet, "$LiveHop" })
	fight("tokenBase", gui, { sheet, "$LiveBase" })
	fight("tokenLater", gui, { sheet, "$LiveBoth" })
	fight("tokenNearer", gui, { sheet, "$LiveNear" })
	fight("tokenUp", gui, { base, "$LiveOuter" })
	fight("tokenBeside", gui, { base, "$LiveBeside" })

	-- A rule in a rule, with priorities that say the opposite.
	local function nest(name: string, outer: { any }, inner: { any }, beside: { any }?)
		local tag = `.Live_{name}`
		rule(rule(sheet, tag, outer[1], outer[2]), "Frame", { Rotation = inner[1] }, inner[2])
		if beside then rule(sheet, tag, { Rotation = beside[1] }, beside[2]) end
		elements[name] = element("Frame", gui, `Live_{name}`)
	end
	nest("nestOuter", { { Rotation = 1 }, 5 }, { 2, -5 })
	nest("nestLow", { {}, 0 }, { 1, 9 }, { 2, 5 })
	nest("nestHigh", { {}, 5 }, { 1, 0 }, { 2, 3 })
	nest("nestTie", { {}, 0 }, { 1, 0 }, { 2, 0 })

	local raised, low, top = sheetOf("Raised", { LiveRaised = 1 }), sheetOf("Low", { LiveRaised = 2 }), sheetOf("Top")
	derive(top, raised, 5)
	derive(top, low)
	local topBox = box(top)
	fight("derivePriority", topBox, { raised, 1, 0 }, { low, 2, 9 })
	fight("tokenPriority", topBox, { top, "$LiveRaised" })

	local inner, other = sheetOf("Inner"), sheetOf("Other")
	local itself, pair, emptyFirst = box(inner), box(inner, other), box("none", inner)
	for index, from in { sheet, inner, other } do
		rule(from, ".LiveIn", { Rotation = index })
	end
	itself:AddTag("LiveIn")
	elements.linkItself = itself
	elements.linkInside, elements.linkPair, elements.linkEmpty = element("Frame", itself, "LiveIn"), element("Frame", pair, "LiveIn"), element("Frame", emptyFirst, "LiveIn")
	fight("linkOuter", itself, { sheet, 1, 9 })
	fight("linkSecond", pair, { other, 1 })
	settle()

	local answers: { [string]: string } = {}
	local wrong: { string } = {}
	for name, at in elements do
		answers[name] = read(at, "Rotation")
		local said: any = 0
		for _, selected in tart.Style.Rules(tart.Style.Sheets(at)) do
			local value = selected.rule:GetProperty("Rotation")
			if value ~= nil and tart.Style.Fits(selected.compound, at) then said = tart.Style.Resolve(value, selected.sheet) or 0 end
		end
		if tostring(said) ~= answers[name] then table.insert(wrong, `{name} {said}`) end
	end
	answers.helper = if #wrong == 0 then "agrees" else table.concat(wrong, " ")
	return answers
end

-- When a selector's error can be read, and that tart.Style.Selector waits for it.
function questions.selector()
	local made = rule(sheet, "Frame", { Rotation = 1 })
	settle()
	made.Selector = "Frame:Hver"
	local answers: { [string]: string } = { atOnce = made.SelectorError }
	tart.Drawn()
	answers.drawn = made.SelectorError
	made.Selector = "Frame"
	answers.stale = made.SelectorError
	tart.Drawn()
	answers.fixed = made.SelectorError
	answers.helper = tostring(tart.Style.Selector(made, "Frame:Hver"))
	answers.helperFixed = tostring(tart.Style.Selector(made, "Frame"))
	local unlinked = Instance.new("StyleSheet")
	unlinked.Parent = gui
	answers.unlinked = tostring(tart.Style.Selector(rule(unlinked, "Frame", {}), "Frame:Hver"))
	local loose = rule(nil, "Frame:Hver", {})
	tart.Drawn(2)
	answers.loose = loose.SelectorError
	answers.helperLoose = tostring(tart.Style.Selector(loose, "Frame:Hver"))
	return answers
end

-- Left up for the next tool: a card only its rule makes red, and one only its rule takes away.
function questions.left()
	rule(sheet, ".LiveRed", { BackgroundColor3 = Color3.new(1, 0, 0) })
	rule(sheet, ".LiveGone", { BackgroundTransparency = 1 })
	local red = element("Frame", gui, "LiveRed")
	red.Name = "Red"
	red.Size = UDim2.fromScale(1, 1)
	element("Frame", gui, "LiveGone")
	link()
	leave()
	return true
end

-- Whatever was left up has gone by now.
function questions.gone()
	return true
end

return questions[ARGS.ask]()
