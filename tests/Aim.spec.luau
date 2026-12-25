--!strict

-- Pointing at a GuiObject, on a stand-in phone screen. Its areas are the ones in the docs of GuiService:GetInsetArea, and
-- it answers GetGuiObjectsAtPosition as documented: from the core UI area's corner, whatever takes input or not, top first.

local roblox: any = require("@lune/roblox")
local task = require("@lune/task")
local loadPlugin = require("./loadPlugin")

local EitherWay = require("../src/plugin/Exec/EitherWay")
local Deadline, Scope = loadPlugin("Exec/Deadline"), loadPlugin("Exec/Scope")

local Spec: { [string]: () -> () } = {}

local Vector2, Rect = roblox.Vector2, roblox.Rect
local AREAS: { [string]: any } = {
	None = Rect.new(-59, -58, 792, 334),
	DeviceSafeInsets = Rect.new(0, -58, 733, 313),
}
local IS: { [string]: { string } } = {
	Frame = { "GuiObject" },
	TextLabel = { "GuiObject" },
	TextButton = { "GuiObject", "GuiButton" },
	ScrollingFrame = { "GuiObject" },
	CanvasGroup = { "GuiObject" },
	ScreenGui = { "LayerCollector" },
	SurfaceGui = { "LayerCollector" },
	PlayerGui = { "BasePlayerGui" },
}
local Names: any = setmetatable({}, {
	__index = function()
		return setmetatable({}, { __index = function(_: any, item: string) return item end })
	end,
})

local methods: any = {}
local function isGui(value: any): boolean
	return type(value) == "table" and getmetatable(value) ~= nil and rawget(value, "ClassName") ~= nil
end
function methods.IsA(self: any, class: string): boolean
	return self.ClassName == class or table.find(IS[self.ClassName] or {}, class) ~= nil
end
function methods.GetFullName(self: any): string
	return if self.Parent then `{self.Parent:GetFullName()}.{self.Name}` else self.Name
end
function methods.GetStyled(self: any, property: string): any
	return self[property]
end
function methods.IsDescendantOf(self: any, other: any): boolean
	return self.Parent ~= nil and (self.Parent == other or self.Parent:IsDescendantOf(other))
end
function methods.FindFirstAncestorWhichIsA(self: any, class: string): any
	local at = self.Parent
	while at and not at:IsA(class) do
		at = at.Parent
	end
	return at
end
function methods.FindFirstChildOfClass(self: any, class: string): any
	for _, child in self.children do
		if child.ClassName == class then return child end
	end
	return nil
end
function methods.GetDescendants(self: any): { any }
	local all = {}
	for _, child in self.children do
		table.insert(all, child)
		table.move(child:GetDescendants(), 1, 1e4, #all + 1, all)
	end
	return all
end

local function make(class: string, name: string, parent: any?, given: { [string]: any }?): any
	local isButton = class == "TextButton"
	local made: any = {
		ClassName = class, Name = name, Parent = parent, children = {},
		Visible = true, Enabled = true, Active = isButton or class == "ScrollingFrame", InputSink = if isButton then "Activate" else "None",
		GuiState = "Idle", Modal = false, ClipsDescendants = class == "ScrollingFrame", AbsoluteRotation = 0,
		ClipToDeviceSafeArea = true, ScreenInsets = "CoreUISafeInsets",
	}
	for key, value in given or {} do
		made[key] = value
	end
	if parent then table.insert(parent.children, made) end
	return setmetatable(made, { __index = methods })
end

local function box(x: number, y: number, width: number, height: number, more: { [string]: any }?): { [string]: any }
	local given = table.clone(more or {})
	given.AbsolutePosition, given.AbsoluteSize = Vector2.new(x, y), Vector2.new(width, height)
	return given
end

local function isOver(gui: any, at: any): boolean
	local half = gui.AbsoluteSize / 2
	local away = at - gui.AbsolutePosition - half
	local angle = -math.rad(gui.AbsoluteRotation)
	local x = away.X * math.cos(angle) - away.Y * math.sin(angle)
	local y = away.X * math.sin(angle) + away.Y * math.cos(angle)
	return math.abs(x) <= half.X and math.abs(y) <= half.Y
end

-- A client with an empty HUD. `landed` lists what each mouse press or finger came down on.
local function client(drawn: any?): any
	local player = make("Player", "Me", make("Players", "Players"))
	local playerGui = make("PlayerGui", "PlayerGui", player)
	function playerGui.GetGuiObjectsAtPosition(_: any, x: number, y: number): { any }
		local found = {}
		local function visit(gui: any)
			if gui.Visible == false or gui.Enabled == false then return end
			local isHit = gui:IsA("GuiObject") and isOver(gui, Vector2.new(x, y))
			if isHit then table.insert(found, 1, gui) end
			if gui.ClipsDescendants and not isHit then return end
			for _, child in gui.children do
				visit(child)
			end
		end
		visit(playerGui)
		return found
	end

	local sent: { string }, landed: { string } = {}, {}
	local function land(at: any)
		local under = playerGui:GetGuiObjectsAtPosition(at.X + AREAS.None.Min.X, at.Y + AREAS.None.Min.Y)
		for _, gui in under do
			if gui.Active then table.insert(landed, gui.Name) return end
		end
		table.insert(landed, "nothing")
	end
	local input: any = { MouseBehavior = "Default" }
	function input.CreateVirtualInput(): any
		return {
			SendMousePosition = function(_: any, at: any) table.insert(sent, `move {at.X},{at.Y}`) end,
			SendMouseButton = function(_: any, at: any, button: string, isDown: boolean)
				table.insert(sent, `{button} {if isDown then "down" else "up"} {at.X},{at.Y}`)
				if isDown then land(at) end
			end,
			SendPointerAction = function(_: any, at: any, action: any) table.insert(sent, `wheel {action.Wheel} {at.X},{at.Y}`) end,
			SendTouch = function(_: any, _: number, state: string, at: any)
				if state == "Begin" then land(at) end
				if state ~= "Change" then table.insert(sent, `{state} {at.X},{at.Y}`) end
			end,
		}
	end
	local services: { [string]: any } = {
		Players = { LocalPlayer = player },
		UserInputService = input,
		RunService = { IsRunning = function(): boolean return true end, IsClient = function(): boolean return true end },
		GuiService = { GetInsetArea = function(_: any, area: string): any return AREAS[area] end },
	}
	local globals = {
		Vector2 = Vector2,
		Enum = Names,
		typeof = function(value: any): string return if isGui(value) then "Instance" else typeof(value) end,
		game = { GetService = function(_: any, name: string): any return services[name] end },
	}
	local modules: any = { Aim = loadPlugin("Lib/Aim", { globals = globals }), EitherWay = EitherWay }
	Scope.Adopt(Scope.Root(Deadline.In(nil), 0))
	Scope.Begin()
	local virtual: any = { problems = {} }
	for name, method in loadPlugin("Lib/Input", { globals = globals, modules = modules, drawn = drawn }) do
		virtual[name] = function(first: any, ...: any)
			local ok, problem
			if first == virtual then ok, problem = pcall(method, ...) else ok, problem = pcall(method, first, ...) end
			if not ok then table.insert(virtual.problems, problem) end
		end
	end
	return {
		input = virtual, sent = sent, landed = landed, mouse = input, player = player,
		screen = playerGui, hud = make("ScreenGui", "Hud", playerGui),
	}
end

local function says(it: any, expected: string)
	local problem = table.remove(it.input.problems)
	assert(problem and string.find(problem, expected, 1, true), `wanted "{expected}", got "{problem}"`)
	assert(#it.sent == 0, `sent {it.sent[1]}`)
end

Spec["a click by name lands on the button, and the same numbers land above it"] = function()
	local it = client()
	local button = make("TextButton", "Buy", it.hud, box(100, 10, 80, 20))
	it.input:Click(button, "right")
	assert(it.sent[2] == "MouseButton2 down 199,78" and it.sent[3] == "MouseButton2 up 199,78", table.concat(it.sent, "|"))
	it.input:Click(140, 20)
	assert(table.concat(it.landed, "|") == "Buy|nothing", table.concat(it.landed, "|"))
end

Spec["methods take a dot as well as a colon, and an error names the line that called"] = function()
	local owner: any = {}
	EitherWay(owner, { Add = function(a: number, b: number?): (number, number?) return a, b end, Fail = function() error("no", 0) end }, owner)
	assert(select("#", owner:Add(1, nil)) == 2 and owner.Add(1) == 1 and owner:Add(1) == 1)
	local _, problem = pcall(function() owner.Fail() end)
	assert(string.find(problem, "Aim.spec.*:%d+: no$"), problem)
end

Spec["it waits a moment for what is coming up, and no longer than that"] = function()
	local it = client()
	local button = make("TextButton", "Play", it.hud, box(0, 0, 100, 100, { Visible = false }))
	task.delay(0.3, function() button.Visible = true end)
	it.input:Click(button)
	assert(it.landed[1] == "Play", it.input.problems[1])
	table.clear(it.sent)
	button.Visible = false
	local started = os.clock()
	it.input:Click(button)
	says(it, "Hud.Play is hidden")
	assert(os.clock() - started < 1.5, "it waited too long")
end

Spec["every pointer call takes an object where it takes numbers"] = function()
	local it = client()
	local list = make("ScrollingFrame", "List", it.hud, box(0, 0, 100, 100))
	make("TextButton", "Row", list, box(0, 0, 100, 100))
	local slot = make("Frame", "Slot", it.hud, box(200, 0, 100, 100))
	it.input:Move(list)
	it.input:Scroll(list, -3)
	it.input:Drag(slot, 400, 300, 1)
	it.input:Drag(300, 300, slot, 1)
	it.input:Touch(slot, 0)
	it.input:Touch({ list, 10, 20 }, 0)
	it.input:Touch({ { slot }, { 5, 5 } }, 0)
	local expected = "move 109,108|wheel -3 109,108|move 309,108|MouseButton1 down 309,108|move 400,300|MouseButton1 up 400,300|"
		.. "move 300,300|MouseButton1 down 300,300|move 309,108|MouseButton1 up 309,108|Begin 309,108|End 309,108|"
		.. "Begin 109,108|End 10,20|Begin 309,108|Begin 5,5"
	local all = table.concat(it.sent, "|")
	assert(string.sub(all, 1, #expected) == expected, all)
	assert(#it.input.problems == 0, it.input.problems[1])
end

Spec["it aims at the middle of the part that shows"] = function()
	local it = client()
	local list = make("ScrollingFrame", "List", it.hud, box(100, 100, 200, 100))
	it.input:Click(make("TextButton", "Half", list, box(100, 180, 200, 60)))
	assert(it.sent[1] == "move 259,248", it.sent[1])
	table.clear(it.sent)
	it.input:Click(make("TextButton", "Edge", it.hud, box(713, 0, 200, 40)))
	assert(it.sent[1] == "move 782,78", it.sent[1])
	table.clear(it.sent)
	-- A diamond whose left half is cut off shows a triangle.
	local pane = make("Frame", "Pane", it.hud, box(400, 100, 200, 200, { ClipsDescendants = true }))
	it.input:Click(make("TextButton", "Diamond", pane, box(350, 150, 100, 100, { AbsoluteRotation = 45 })))
	assert(it.sent[1] == "move 482,258", it.sent[1])
	assert(table.concat(it.landed, "|") == "Half|Edge|Diamond", table.concat(it.landed, "|"))
end

Spec["what can't be clicked says why in one line, and nothing is sent"] = function()
	local it = client()
	local menu = make("Frame", "Menu", it.hud, box(0, 0, 300, 300))
	local function button(name: string, ...: any): any
		return make("TextButton", name, menu, box(...))
	end
	menu.Visible = false
	it.input:Click(button("Hidden", 0, 0, 50, 50))
	says(it, "Click: Hud.Menu.Hidden is hidden: Hud.Menu has Visible = false")
	menu.Visible = true
	it.hud.Enabled = false
	it.input:Click(menu)
	says(it, "is hidden: Hud has Enabled = false")
	it.hud.Enabled = true
	it.input:Click(button("Flat", 0, 0, 50, 0))
	says(it, "Hud.Menu.Flat has no size: 50x0")
	it.input:Click(button("Gone", -500, 0, 50, 50))
	says(it, "Hud.Menu.Gone is off screen")
	it.input:Click(button("Off", 0, 0, 50, 50, { Active = false }))
	says(it, "is inactive: Active = false")
	it.input:Click(button("Dead", 0, 0, 50, 50, { GuiState = "NonInteractable" }))
	says(it, "is inactive: not Interactable")
	local list = make("ScrollingFrame", "List", it.hud, box(0, 100, 100, 100))
	it.input:Click(make("TextButton", "Row9", list, box(0, 400, 100, 20)))
	says(it, "Hud.List.Row9 is out of view, cut off by Hud.List. Scroll it there first")
	it.input:Click(nil)
	says(it, "Click: it wants x, y or a GuiObject, not nil")
	it.input:Click(it.hud)
	says(it, "is a ScreenGui, not a GuiObject")
	it.input:Click(make("TextButton", "Buy", make("ScreenGui", "Hud", make("StarterGui", "StarterGui")), box(0, 0, 50, 50)))
	says(it, "isn't in a ScreenGui of this player's PlayerGui")
	it.input:Click(make("TextButton", "Sign", make("SurfaceGui", "Face", it.screen), box(0, 0, 50, 50)))
	says(it, "is on a SurfaceGui, in the 3D world")
end

Spec["what covers it is named, unless it lets a click through"] = function()
	local it = client()
	local button = make("TextButton", "Buy", it.hud, box(0, 0, 100, 100))
	local popup = make("ScreenGui", "Popup", it.screen)
	local shade = make("Frame", "Shade", popup, box(0, 0, 733, 313, { Active = true }))
	it.input:Click(button)
	says(it, "Hud.Buy is covered by Popup.Shade")
	it.input:Move(button)
	says(it, "Move: Hud.Buy is covered by Popup.Shade")
	shade.Active = false
	it.input:Click(button)
	assert(it.landed[1] == "Buy", it.input.problems[1])
	table.clear(it.sent)
	make("TextButton", "Close", button, box(40, 40, 20, 20))
	it.input:Click(button)
	says(it, "Hud.Buy is covered by Hud.Buy.Close")
end

Spec["a locked mouse can't be aimed, unless a Modal button frees it, and a finger always can"] = function()
	local it = client()
	local button = make("TextButton", "Buy", it.hud, box(0, 0, 100, 100))
	it.mouse.MouseBehavior = "LockCenter"
	it.input:Click(button)
	says(it, "the mouse is locked (MouseBehavior), so it can't reach Hud.Buy")
	it.input:Touch({ button })
	button.Modal = true
	it.input:Click(button)
	assert(table.concat(it.landed, "|") == "Buy|Buy", it.input.problems[1])
end

Spec["what follows a click is asked of the game after the click"] = function()
	local it: any
	it = client({ FROZEN = "Studio isn't drawing", Frames = function(): boolean
		if it.landed[1] == "Open" and it.menu then it.menu.Visible = true end
		return true
	end })
	make("TextButton", "Open", it.hud, box(0, 0, 100, 100))
	it.menu = make("TextButton", "Buy", it.hud, box(200, 0, 100, 100, { Visible = false }))
	it.input:Click(it.hud.children[1])
	it.input:Click(it.menu)
	assert(table.concat(it.landed, "|") == "Open|Buy", it.input.problems[1])
end

return Spec
