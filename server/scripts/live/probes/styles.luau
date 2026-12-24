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
	task.wait(0.3)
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
	local RunService = game:GetService("RunService")
	local startedAt = os.clock()
	link()
	RunService.PreRender:Wait()
	RunService.Heartbeat:Wait()
	return { ms = (os.clock() - startedAt) * 1000, value = read(frame, "Rotation"), corner = read(frame, "CornerRadius", "::UICorner") }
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
