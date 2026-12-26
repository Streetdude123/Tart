--!strict

-- Where to point to hit a GuiObject as a person would, or why nobody could.

local GuiService = game:GetService("GuiService")
local Players = game:GetService("Players")
local UserInputService = game:GetService("UserInputService")

local Aim = {}

type Shape = { Vector2 }

local LEAST_AREA = 1 -- pixels
-- Studio finds a new object after up to 4 frames, which take most of a second in a covered window's 5 a second.
local COMING_UP_SECONDS = 1

local function styled(gui: any, property: string): any
	local ok, value = pcall(gui.GetStyled, gui, property)
	return if ok then value else gui[property]
end

local function nameOf(gui: Instance): string
	local full = gui:GetFullName()
	return string.match(full, "%.PlayerGui%.(.+)$") or full
end

local function boxOf(gui: GuiObject): Shape
	local half = gui.AbsoluteSize / 2
	local middle = gui.AbsolutePosition + half
	local angle = math.rad(gui.AbsoluteRotation)
	local across = Vector2.new(math.cos(angle), math.sin(angle))
	local down = Vector2.new(-across.Y, across.X)
	return {
		middle - across * half.X - down * half.Y,
		middle + across * half.X - down * half.Y,
		middle + across * half.X + down * half.Y,
		middle - across * half.X + down * half.Y,
	}
end

local function boxOfRect(rect: Rect): Shape
	return { rect.Min, Vector2.new(rect.Max.X, rect.Min.Y), rect.Max, Vector2.new(rect.Min.X, rect.Max.Y) }
end

local function cross(a: Vector2, b: Vector2): number
	return a.X * b.Y - a.Y * b.X
end

-- The part of one convex shape that is inside another.
local function overlap(shape: Shape, by: Shape): Shape
	for index, from in by do
		local along = by[index % #by + 1] - from
		local kept: Shape = {}
		for number, point in shape do
			local after = shape[number % #shape + 1]
			local here, there = cross(along, point - from), cross(along, after - from)
			if here >= 0 then table.insert(kept, point) end
			if here * there < 0 then table.insert(kept, point + (after - point) * (here / (here - there))) end
		end
		shape = kept
	end
	return shape
end

local function middleOf(shape: Shape): (Vector2, number)
	local doubled, sum = 0, Vector2.zero
	for index = 2, #shape - 1 do
		local a, b, c = shape[1], shape[index], shape[index + 1]
		local part = cross(b - a, c - a)
		doubled += part
		sum += (a + b + c) * (part / 3)
	end
	return if doubled > 0 then sum / doubled else Vector2.zero, doubled / 2
end

local function hiddenBy(gui: GuiObject): string?
	local at: any = gui
	while at and not at:IsA("BasePlayerGui") do
		if at:IsA("GuiObject") and styled(at, "Visible") == false then return `{nameOf(at)} has Visible = false` end
		if at:IsA("LayerCollector") and not at.Enabled then return `{nameOf(at)} has Enabled = false` end
		at = at.Parent
	end
	return nil
end

local function clips(gui: any): boolean
	if gui:IsA("CanvasGroup") then return true end
	-- The engine doesn't clip by a rotated object.
	return gui:IsA("GuiObject") and gui.AbsoluteRotation == 0 and styled(gui, "ClipsDescendants") == true
end

local function takesInput(gui: any): boolean
	if gui:IsA("GuiButton") or styled(gui, "Active") then return true end
	-- An older Studio has no InputSink.
	local ok, sink = pcall(function() return gui.InputSink end)
	return ok and sink ~= Enum.InputSink.None
end

-- A shown Modal button frees a locked mouse.
local function isMouseLocked(playerGui: Instance): boolean
	if UserInputService.MouseBehavior == Enum.MouseBehavior.Default then return false end
	for _, gui in playerGui:GetDescendants() do
		if gui:IsA("GuiButton") and gui.Modal and not hiddenBy(gui) then return false end
	end
	return true
end

-- The middle of what shows of `target`, measured as VirtualInput does it: from the corner of the full screen, while
-- AbsolutePosition starts below the top bar. A press must reach the object itself, anything else may go to what's in it.
local function at(target: Instance, isPress: boolean, isMouse: boolean): (Vector2?, string?)
	if not target:IsA("GuiObject") then return nil, `{target:GetFullName()} is a {target.ClassName}, not a GuiObject` end
	local gui: GuiObject = target
	local name = nameOf(gui)
	local layer: any = gui:FindFirstAncestorWhichIsA("LayerCollector")
	if layer and not layer:IsA("ScreenGui") then
		return nil, `{name} is on a {layer.ClassName}, in the 3D world. Pass the x, y of camera:WorldToViewportPoint(where it is)`
	end
	local playerGui: any = Players.LocalPlayer:FindFirstChildOfClass("PlayerGui")
	if not layer or not playerGui or not layer:IsDescendantOf(playerGui) then
		return nil, `{name} isn't in a ScreenGui of this player's PlayerGui, so it isn't on screen`
	end

	local hidden = hiddenBy(gui)
	if hidden then return nil, `{name} is hidden: {hidden}` end
	local size = gui.AbsoluteSize
	if size.X <= 0 or size.Y <= 0 then return nil, `{name} has no size: {size.X}x{size.Y}` end
	if isPress and gui:IsA("GuiButton") then
		if not styled(gui, "Active") then return nil, `{name} is inactive: Active = false` end
		if gui.GuiState == Enum.GuiState.NonInteractable then return nil, `{name} is inactive: not Interactable` end
	end

	local shown = boxOf(gui)
	local middle: Vector2, area: number
	local around: any = gui.Parent
	while around ~= layer do
		if clips(around) then
			shown = overlap(shown, boxOf(around))
			middle, area = middleOf(shown)
			if area < LEAST_AREA then
				local scroll = if around:IsA("ScrollingFrame") then `. Scroll it there first, as a player would` else ""
				return nil, `{name} is out of view, cut off by {nameOf(around)}{scroll}`
			end
		end
		around = around.Parent
	end
	local isSafe = layer.ClipToDeviceSafeArea and layer.ScreenInsets ~= Enum.ScreenInsets.None
	local screen = GuiService:GetInsetArea(if isSafe then Enum.ScreenInsets.DeviceSafeInsets else Enum.ScreenInsets.None)
	middle, area = middleOf(overlap(shown, boxOfRect(screen)))
	if area < LEAST_AREA then return nil, `{name} is off screen` end
	if isMouse and isMouseLocked(playerGui) then
		return nil, `the mouse is locked (MouseBehavior), so it can't reach {name}`
	end

	-- Whole pixels, less the rounding error of 50 coming out as 49.9999.
	local x, y = math.floor(middle.X + 0.01), math.floor(middle.Y + 0.01)
	local found: { any } = playerGui:GetGuiObjectsAtPosition(x, y)
	for _, over in found do
		if over == gui then return Vector2.new(x, y) - GuiService:GetInsetArea(Enum.ScreenInsets.None).Min, nil end
		if takesInput(over) and (isPress or not over:IsDescendantOf(gui)) then
			return nil, `{name} is covered by {nameOf(over)}`
		end
	end
	return nil, `{name} isn't what Studio finds in its place: {if found[1] then nameOf(found[1]) else "nothing"}`
end

-- What is on its way up can be pointed at once it is there, as someone playing would.
function Aim.Reach(target: Instance, isPress: boolean, isMouse: boolean): (Vector2?, string?)
	local endsAt = os.clock() + COMING_UP_SECONDS
	while true do
		local point, why = at(target, isPress, isMouse)
		if point or os.clock() >= endsAt then return point, why end
		task.wait()
	end
end

-- What of the player's own UI takes a press at a point of the full screen.
function Aim.Over(point: Vector2): GuiObject?
	local playerGui: any = Players.LocalPlayer:FindFirstChildOfClass("PlayerGui")
	local at = point + GuiService:GetInsetArea(Enum.ScreenInsets.None).Min
	for _, gui in if playerGui then playerGui:GetGuiObjectsAtPosition(at.X, at.Y) else {} do
		if takesInput(gui) then return gui end
	end
	return nil
end

-- A point of the full screen where a press reaches the world, the middle if there is one there.
function Aim.Free(): Vector2
	local size = workspace.CurrentCamera.ViewportSize
	for _, y in { 0.5, 0.35, 0.65 } do
		for _, x in { 0.5, 0.35, 0.65, 0.2, 0.8 } do
			local point = Vector2.new(math.floor(size.X * x), math.floor(size.Y * y))
			if not Aim.Over(point) then return point end
		end
	end
	return size // 2
end

-- For what reads the screen as it aims at it.
Aim.Styled, Aim.NameOf, Aim.BoxOf, Aim.BoxOfRect = styled, nameOf, boxOf, boxOfRect
Aim.Overlap, Aim.MiddleOf, Aim.Clips = overlap, middleOf, clips

return Aim
