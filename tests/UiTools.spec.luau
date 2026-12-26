--!strict

local fs = require("@lune/fs")
local roblox: any = require("@lune/roblox")
local loadPlugin = require("./loadPlugin")
local Reply = require("../src/plugin/Exec/Reply")
local Serialize = require("../src/plugin/Exec/Serialize")

local Color3, Vector2, UDim = roblox.Color3, roblox.Vector2, roblox.UDim
local Enum: any = roblox.Enum

local Spec: { [string]: () -> () } = {}

local DEFAULTS: { [string]: { [string]: any } } = {
	Frame = { BackgroundColor3 = Color3.new(1, 1, 1), BackgroundTransparency = 0, Visible = true },
	TextLabel = { BackgroundColor3 = Color3.new(1, 1, 1), BackgroundTransparency = 1, Visible = true, TextSize = 14, Text = "" },
	ScreenGui = { Enabled = true },
}
local KINDS: { [string]: { string } } = {
	GuiObject = { "Frame", "TextLabel", "ImageLabel" }, LayerCollector = { "ScreenGui" },
}

-- Stands in for an Instance: what is set on it, its class's defaults, and `styled` for what rules gave it.
local function node(class: string, name: string, parent: any, fields: { [string]: any }?): any
	local own: { [string]: any } = fields or {}
	local children: { any } = {}
	local self: any
	local methods: { [string]: any } = {
		ClassName = class,
		Name = name,
		Parent = parent,
		AbsoluteSize = Vector2.new(100, 100),
		TextBounds = Vector2.new(10, 10),
		IsA = function(_: any, asked: string): boolean
			return asked == class or KINDS[asked] ~= nil and table.find(KINDS[asked], class) ~= nil
		end,
		GetChildren = function(): any return children end,
		GetFullName = function(): string
			return if parent then `{parent:GetFullName()}.{name}` else name
		end,
		FindFirstChildOfClass = function(_: any, asked: string): any
			for _, child in children do
				if child.ClassName == asked then return child end
			end
			return nil
		end,
		GetStyled = function(_: any, property: string, phantom: string?): any
			if phantom then
				-- What Studio says of one that isn't there: devforum.roblox.com/t/4817784
				local made: any = own.phantoms and own.phantoms[phantom]
				assert(made, "GetStyled: Selector segment not found (pseudo-instance does not exist)")
				return made[property]
			end
			local given: any = own.styled and own.styled[property]
			return if given ~= nil then given else self[property]
		end,
		GetAttribute = function(_: any, attribute: string): any return own.tokens and own.tokens[attribute] end,
		GetProperty = function(_: any, property: string): any return own.sets[property] end,
		GetProperties = function(): any return own.sets end,
		Destroy = function() end,
	}
	self = setmetatable({}, { __index = function(_: any, key: string): any
		if own[key] ~= nil then return own[key] end
		if methods[key] ~= nil then return methods[key] end
		local value = (DEFAULTS[class] or {})[key]
		assert(value ~= nil or key == "Parent" or key == "tags", `{key} is not a valid member of {class}`)
		return value
	end })
	function methods.GetDescendants(): any
		local all: { any } = {}
		for _, child in children do
			table.insert(all, child)
			for _, deeper in child:GetDescendants() do
				table.insert(all, deeper)
			end
		end
		return all
	end
	if parent then table.insert(parent:GetChildren(), self) end
	return self
end

local function rule(parent: any, selector: string, sets: { [string]: any }, priority: number?, problem: string?): any
	return node("StyleRule", selector, parent, { Selector = selector, sets = sets, Priority = priority or 0, SelectorError = problem or "" })
end

-- What a call of `tool` answers, through Dispatch as the server's calls come.
local function answered(tool: any, arguments: any): (any, any)
	local reply: any = nil
	loadPlugin("Bridge/Dispatch", { modules = { Registry = { byName = { tool = tool } } } }).Handle(function(message: any): (boolean, string?, number?)
		reply = message
		return true, nil, 0
	end, { id = "ui-1", method = "tool/call", params = { name = "tool", remainingMs = 60000, arguments = arguments } })
	return reply.result, reply.job
end

local function textOf(reply: any): string
	return table.concat(Reply.Texts(reply), "\n")
end

local function run(tool: string, root: any, arguments: any, drawn: any?): string
	local game = { GetService = function(): any
		return {
			GetTags = function(_: any, instance: any): any return instance.tags or {} end,
			HasTag = function(_: any, instance: any, tag: string): boolean return table.find(instance.tags or {}, tag) ~= nil end,
		}
	end }
	local function kindOf(value: any): string
		return if type(value) == "table" and value.IsA then "Instance" else (roblox.typeof or typeof)(value)
	end
	local globals: any = {
		game = game, Enum = Enum, Color3 = Color3, UDim = UDim, typeof = kindOf,
		Instance = { new = function(class: string): any
			assert(DEFAULTS[class], "Unable to create")
			return node(class, class, nil)
		end },
	}
	local reply = answered(loadPlugin(`Tools/{tool}`, {
		drawn = drawn,
		modules = {
			Path = { Resolve = function(): any return root end },
			Serialize = Serialize,
			Style = loadPlugin("Lib/Style", { globals = globals }),
		},
		globals = globals,
	}), arguments)
	assert(not reply.isError, reply.content[1].text)
	return textOf(reply)
end

local function contains(text: string, expected: string)
	assert(string.find(text, expected, 1, true), `no "{expected}" in:\n{text}`)
end

-- A screen with a sheet linked to it.
local function screen(tokens: { [string]: any }?): (any, any)
	local gui, sheet = node("ScreenGui", "Hud", nil), node("StyleSheet", "Design", nil, { tokens = tokens })
	node("StyleLink", "StyleLink", gui, { StyleSheet = sheet })
	return gui, sheet
end

Spec["inspect_style shows the rules that fit, counts the rest, and says who won"] = function()
	local gui, sheet = screen({ Surface = "$Dark", Dark = Color3.new(0, 0, 0) })
	local card = node("Frame", "Shop", gui, { tags = { "Card" }, styled = { BackgroundColor3 = Color3.new(0, 0, 0) } })
	rule(sheet, "Frame", { BackgroundColor3 = Color3.new(1, 0, 0) })
	rule(sheet, ".Card", { BackgroundColor3 = "$Surface" }, 5)
	rule(sheet, ".Row", { BackgroundColor3 = Color3.new(0, 1, 0) })
	rule(sheet, "Frame:Hver", { Visible = false }, 0, "unknown state")
	local text = run("InspectStyle", card, { root = "Hud.Shop" })
	contains(text, "SELECTOR ERROR in Frame:Hver: unknown state")
	contains(text, "BackgroundColor3 rgb(0, 0, 0), from a rule\n  [5] .Card = $Surface (rgb(0, 0, 0))\n  [0] Frame = rgb(255, 0, 0)\n  1 rule(s) that don't fit")
	contains(text, "class default and in no rule: BackgroundTransparency")
	assert(not string.find(text, "TextSize", 1, true) and not string.find(text, ".Row", 1, true), text)
	contains(run("InspectStyle", card, { root = "Hud.Shop", properties = { "BackgroundColor3" } }), "1 rule(s) that don't fit: .Row")
end

Spec["tart.Style names what Studio would have ignored: a property the class lacks, a selector it can't read"] = function()
	local destroyed = 0
	local readBy: any = nil
	local drawing = { Frames = function(): boolean return readBy() end }
	local Style = loadPlugin("Lib/Style", { drawn = drawing, globals = { game = { GetService = function() end }, Instance = { new = function(class: string): any
		assert(DEFAULTS[class], "Unable to create")
		return node(class, class, nil, { Destroy = function() destroyed += 1 end })
	end } } })
	local set: any = nil
	local drawn, isInGame = 0, true
	local made: any = { SelectorError = "", IsDescendantOf = function() return isInGame end, SetProperties = function(_: any, properties: any) set = properties end }
	local missing = Style.Apply(made, "TextLabel", { TextSize = 18, Colour = "$Accent", Bold = true })
	assert(table.concat(missing, " ") == "Bold Colour" and set.TextSize == 18 and set.Colour == nil and destroyed == 1)
	set = nil
	local _, problem = Style.Apply(made, "GuiObject", { TextSize = 18 })
	assert(set == nil and string.find(problem, `can't check against "GuiObject"`, 1, true), problem)
	-- As in Studio, a drawn frame is what sets the error.
	readBy = function(): boolean
		drawn += 1
		made.SelectorError = if made.Selector == "Frame:Hver" then "unknown state" else ""
		return true
	end
	assert(Style.Selector(made, "Frame:Hver") == "unknown state" and made.Selector == "Frame:Hver")
	assert(Style.Selector(made, "Frame:Hover") == nil and drawn == 2)
	readBy = function(): boolean return false end
	contains(Style.Selector(made, "Frame:Hver"), "it drew none")
	isInGame = false
	contains(Style.Selector(made, "Frame:Hver"), "in the DataModel")
	local read = Style.Read(node("TextLabel", "A", nil, { styled = { TextSize = 20 } }), { "TextSize", "Colour" })
	assert(read.TextSize == 20 and read.Colour == 'no property "Colour"')
end

Spec["inspect_style lists rules in the order Studio ranks them: the nearer sheet, the derive, then the priority"] = function()
	local gui, sheet = screen({ Clear = 0.1 })
	local function derived(from: any, name: string, priority: number, tokens: any?): any
		local made = node("StyleSheet", name, nil, { tokens = tokens })
		node("StyleDerive", "StyleDerive", from, { StyleSheet = made, Priority = priority })
		return made
	end
	local first, last = derived(sheet, "First", 0, { Clear = 0.4 }), derived(sheet, "Last", 0)
	local raised, deep = derived(sheet, "Raised", 1), derived(last, "Deep", 9)
	node("StyleDerive", "StyleDerive", deep, { StyleSheet = sheet, Priority = 0 })
	rule(deep, "Frame", { BackgroundTransparency = 0.5 }, 9)
	rule(first, "Frame", { BackgroundTransparency = "$Clear" }, 9)
	rule(last, "Frame", { BackgroundTransparency = 0.3 })
	rule(raised, "Frame", { BackgroundTransparency = 0.2 })
	local outer = rule(sheet, "Frame", { BackgroundTransparency = 0.6 }, 1)
	rule(outer, ".Card", { BackgroundTransparency = 0.7 }, -5)
	rule(rule(sheet, "Frame", {}), ".Card", { BackgroundTransparency = 0.8 }, 9)
	local text = run("InspectStyle", node("Frame", "A", gui, { tags = { "Card" } }), { root = "x", properties = { "BackgroundTransparency" } })
	contains(text, table.concat({
		"  [-5] Frame.Card = 0.7", "  [1] Frame = 0.6", "  [9] Frame.Card = 0.8", "  [0] Frame = 0.2, in Raised",
		"  [0] Frame = 0.3, in Last", "  [9] Frame = $Clear (0.4), in First", "  [9] Frame = 0.5, in Deep",
	}, "\n"))
end

Spec["inspect_style goes by the nearest link that has a sheet, the first of two under one parent"] = function()
	local gui, sheet = screen()
	rule(sheet, "Frame", { Visible = false }, 9)
	local inner, other = node("StyleSheet", "Inner", nil), node("StyleSheet", "Other", nil)
	rule(inner, ".Inner", { Visible = false })
	local box = node("Frame", "Box", gui)
	node("StyleLink", "StyleLink", box, { StyleSheet = inner })
	node("StyleLink", "StyleLink", box, { StyleSheet = other })
	contains(run("InspectStyle", node("Frame", "A", box), { root = "x" }), "1 rule(s) in 1 sheet(s)")
	local empty = node("Frame", "Empty", box)
	node("StyleLink", "StyleLink", empty, { StyleSheet = false })
	contains(run("InspectStyle", empty, { root = "x", properties = { "Visible" } }), "1 rule(s) that don't fit: .Inner")
end

Spec["inspect_style doesn't call a value direct when the class has no defaults to compare with"] = function()
	local gui = screen()
	local text = run("InspectStyle", node("CoreThing", "Bar", gui, { Visible = true }), { root = "x", properties = { "Visible" } })
	contains(text, "Visible true, set on the instance, or the class default")
end

Spec["a nested rule carries its outer selector, and each side of a comma counts"] = function()
	local gui, sheet = screen()
	rule(rule(sheet, "Frame.Card, Frame.Row", {}), "::UICorner", { CornerRadius = UDim.new(0, 4) })
	rule(rule(sheet, "Frame.Card", {}), ":Hover", { BackgroundTransparency = 0.5 })
	local card = node("Frame", "A", gui, { tags = { "Card" }, phantoms = { ["::UICorner"] = { CornerRadius = UDim.new(0, 4) } } })
	contains(run("InspectStyle", card, { root = "x" }), "[0] Frame.Card:Hover = 0.5")
	contains(run("InspectStyle", card, { root = "x", properties = { "CornerRadius" } }), "CornerRadius UDim.new(0, 4), on ::UICorner\n  [0] Frame.Card::UICorner = ")
	local row = node("Frame", "B", gui, { tags = { "Row" } })
	contains(run("InspectStyle", row, { root = "x", properties = { "CornerRadius" } }), "CornerRadius not in effect, on ::UICorner")
end

Spec["a nested class name narrows the outer selector, and only an arrow reaches into it"] = function()
	local gui, sheet = screen()
	local outer = rule(sheet, ".Card", {})
	rule(outer, "Frame", { BackgroundTransparency = 0.1 })
	rule(outer, ">> Frame", { BackgroundTransparency = 0.2 })
	local card = node("Frame", "A", gui, { tags = { "Card" } })
	local inner = node("Frame", "B", card)
	contains(run("InspectStyle", card, { root = "x" }), "  [0] .Card Frame = 0.1")
	local text = run("InspectStyle", inner, { root = "x" })
	contains(text, "  [0] .Card >> Frame = 0.2")
	assert(not string.find(text, "[0] .Card Frame = 0.1", 1, true), text)
end

Spec["audit_ui sees a phantom that has a name"] = function()
	local gui, sheet = screen()
	rule(sheet, ".Card::UICorner #Round", { CornerRadius = UDim.new(0, 4) })
	rule(sheet, ".Card::UIStroke #Outer", { Transparency = 0 })
	node("Frame", "Card", gui, { phantoms = {
		["::UICorner #Round"] = { CornerRadius = UDim.new(0, 4) },
		["::UIStroke #Outer"] = { Color = Color3.new(0, 0, 0), Transparency = 0, ApplyStrokeMode = Enum.ApplyStrokeMode.Border, Enabled = true },
	} })
	contains(run("AuditUi", gui, {}), "FAIL strokeAndCorner 1 (limit 0.25)")
end

Spec["audit_ui sees real modifiers and phantoms alike, and none that is off"] = function()
	local gui = screen()
	local corner = { CornerRadius = UDim.new(0, 4) }
	local stroke = { Color = Color3.new(0, 0, 0), Transparency = 0, ApplyStrokeMode = Enum.ApplyStrokeMode.Border, Enabled = true }
	node("Frame", "Styled", gui, { phantoms = { ["::UICorner"] = corner, ["::UIStroke"] = stroke } })
	local real = node("Frame", "Real", gui)
	node("UICorner", "UICorner", real, corner)
	node("UIStroke", "UIStroke", real, stroke)
	local off = table.clone(stroke)
	off.Enabled = false
	node("Frame", "Off", gui, { phantoms = { ["::UICorner"] = corner, ["::UIStroke"] = off } })
	contains(run("AuditUi", gui, {}), "FAIL strokeAndCorner 0.67 (limit 0.25) -- 2 of 3 boxes: Styled, Real")
end

Spec["audit_ui leaves out whatever is inside something hidden"] = function()
	local gui = screen()
	node("Frame", "Shown", gui)
	node("Frame", "Inner", node("Frame", "Closed", gui, { Visible = false }))
	node("Frame", "Inner", node("ScreenGui", "Off", gui, { Enabled = false }))
	node("Frame", "Inner", node("Frame", "StyledAway", gui, { styled = { Visible = false } }))
	contains(run("AuditUi", gui, {}), "1 boxes, 0 painted plates, 0 labels")
end

Spec["audit_ui names each kind of offender once, and says how many it leaves out"] = function()
	local gui = screen()
	for _ = 1, 12 do
		node("Frame", "Plate", gui)
	end
	for index = 1, 7 do
		node("Frame", `Box{index}`, gui)
	end
	contains(run("AuditUi", gui, {}), "19 of 19 boxes with no gradient or shadow: Plate x12, Box1, Box2, Box3, Box4, 3 more")
end

-- What screenshot_ui sends for `root`, and how many styled reads it made.
local function shoot(root: any, drawn: any?): (any, string)
	local services: any = {
		AssetService = {},
		EncodingService = { Base64Encode = function(_: any, bytes: buffer): buffer
			return buffer.fromstring(`{buffer.len(bytes)} bytes`)
		end },
	}
	local globals: any = { Enum = Enum, Vector2 = Vector2, game = { GetService = function(_: any, name: string): any return services[name] or {} end } }
	local reply, job = answered(loadPlugin("Tools/ScreenshotUi", {
		drawn = drawn,
		modules = {
			Canvas = loadPlugin("Lib/Canvas", { globals = globals }),
			Path = { Resolve = function(): any return root end }, Style = loadPlugin("Lib/Style", { globals = globals }),
		},
		globals = globals,
	}), { root = "Hud" })
	assert(not reply.isError, reply.content[1].text)
	return job, textOf(reply)
end

Spec["screenshot_ui sends the corner a style rule gives an element"] = function()
	local gui = screen()
	local place = { AbsolutePosition = Vector2.new(0, 0), AbsoluteRotation = 0, ZIndex = 1, ClipsDescendants = false }
	local fields: { [string]: any } = table.clone(place)
	fields.phantoms = { ["::UICorner"] = { CornerRadius = UDim.new(0, 6) } }
	node("Frame", "Card", gui, fields)
	local hud = setmetatable({ AbsolutePosition = Vector2.new(0, 0), ZIndexBehavior = Enum.ZIndexBehavior.Sibling }, { __index = gui })
	local nodes = shoot(hud).nodes
	assert(#nodes == 1 and nodes[1].corner == 6)
end

Spec["screenshot_ui sends an EditableImage's pixels, read once however many labels show it, unless it is big or can't be read"] = function()
	local gui = screen()
	local hud = setmetatable({ AbsolutePosition = Vector2.new(0, 0), ZIndexBehavior = Enum.ZIndexBehavior.Sibling }, { __index = gui })
	local reads = 0
	local function image(side: number, problem: string?): any
		return { Size = Vector2.new(side, side), IsA = function(_: any, class: string): boolean return class == "EditableImage" end, ReadPixelsBuffer = function(): buffer
			reads += 1
			if problem then error(problem) end
			return buffer.create(side * side * 4)
		end }
	end
	local icon = image(64)
	for index, object in { icon, icon, image(256), image(64, "Mesh / Image APIs are off") } do
		node("ImageLabel", `Label{index}`, gui, {
			AbsolutePosition = Vector2.new(0, 0), AbsoluteRotation = 0, ZIndex = index, ClipsDescendants = false, Visible = true,
			BackgroundColor3 = Color3.new(1, 1, 1), BackgroundTransparency = 1, ImageColor3 = Color3.new(1, 1, 1), ImageTransparency = 0,
			ImageContent = { SourceType = Enum.ContentSourceType.Object, Object = object }, ScaleType = Enum.ScaleType.Stretch,
		})
	end
	local got: { string } = {}
	for index, drawn in shoot(hud).nodes do
		got[index] = `{drawn.image.px} {drawn.image.pw}x{drawn.image.ph}`
	end
	local pixels = `{64 * 64 * 4} bytes 64x64`
	assert(table.concat(got, ", ") == `{pixels}, {pixels}, nil nilxnil, nil nilxnil`, table.concat(got, ", "))
	assert(reads == 2, `{reads} reads`)
end

Spec["ScreenGuis that share a DisplayOrder are drawn in the order they were added"] = function()
	local container = node("Folder", "PlayerGui", nil)
	local place = { AbsolutePosition = Vector2.new(0, 0), AbsoluteRotation = 0, ZIndex = 1, ClipsDescendants = false }
	for index = 1, 12 do
		local gui = node("ScreenGui", `Gui{index}`, container, {
			DisplayOrder = 0, ZIndexBehavior = Enum.ZIndexBehavior.Sibling, AbsolutePosition = Vector2.new(0, 0),
		})
		local fields: { [string]: any } = table.clone(place)
		fields.AbsolutePosition = Vector2.new(index, 0)
		node("Frame", "Card", gui, fields)
	end
	for index, drawn in shoot(container).nodes do
		assert(drawn.x == index, `{drawn.x} came {index}`)
	end
end

-- A card whose rule reaches it with the next drawn frame, as in Studio, and what stands in for the drawing.
local function lateCard(draws: boolean): (any, any, any)
	local gui = screen()
	local styled: { [string]: any } = {}
	local card = node("Frame", "Card", gui, {
		AbsolutePosition = Vector2.new(0, 0), AbsoluteRotation = 0, ZIndex = 1, ClipsDescendants = false, styled = styled,
	})
	local hud = setmetatable({ AbsolutePosition = Vector2.new(0, 0), ZIndexBehavior = Enum.ZIndexBehavior.Sibling }, { __index = gui })
	local drawn = { waits = 0, longest = 0 }
	function drawn.Frames(_: number, seconds: number?): boolean
		drawn.waits += 1
		drawn.longest = math.max(drawn.longest, seconds or 5)
		if draws then styled.BackgroundTransparency = 1 end
		return draws
	end
	return hud, card, drawn
end

Spec["styles set just before the call are in what the UI tools answer"] = function()
	local hud, card, drawn = lateCard(true)
	contains(run("AuditUi", hud, {}, drawn), ": 0 boxes")
	hud, card, drawn = lateCard(true)
	local text = run("InspectStyle", card, { root = "x", properties = { "BackgroundTransparency" } }, drawn)
	contains(text, "BackgroundTransparency 1, from a rule")
	hud, card, drawn = lateCard(true)
	local job, said = shoot(hud, drawn)
	assert(job.nodes[1].a == 0, "drawn without its styles")
	for _, answer in { text, said } do
		assert(not string.find(answer, "isn't drawing", 1, true), answer)
	end
end

Spec["with the display off the UI tools answer soon, and say what may be missing"] = function()
	local hud, card, drawn = lateCard(false)
	local _, said = shoot(hud, drawn)
	for _, text in { run("AuditUi", hud, {}, drawn), run("InspectStyle", card, { root = "x" }, drawn), said } do
		contains(text, "\nStudio isn't drawing")
	end
	assert(drawn.waits == 3 and drawn.longest <= 0.5, `{drawn.waits} waits, up to {drawn.longest} s`)
end

Spec["a test server, which never draws, isn't said to have stopped"] = function()
	local server = { IsClient = function(): boolean return false end }
	local styled = loadPlugin("Capture/Styled", {
		drawn = { Frames = function(): boolean return false end },
		globals = { game = { GetService = function(): any return server end } },
	})
	assert(styled.Await() == nil)
end

Spec["every tool that reads styled values waits for them"] = function()
	local forgot: { string } = {}
	for _, name in fs.readDir("src/plugin/Tools") do
		local source = fs.readFile(`src/plugin/Tools/{name}`)
		for _, reader in { "GetStyled", "Lib.Style", "script.Parent.ScreenshotUi", "script.Parent.AuditUi" } do
			if string.find(source, reader, 1, true) and not string.find(source, "Styled.Await", 1, true) then
				table.insert(forgot, `{name} ({reader})`)
			end
		end
	end
	assert(#forgot == 0, `no Styled.Await in {table.concat(forgot, ", ")}`)
end

return Spec
