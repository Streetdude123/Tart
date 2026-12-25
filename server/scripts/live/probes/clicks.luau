-- A timeline event of client 1: makes one small screen per case, points at it, and leaves what came of each in
-- tart.state.clicks. "N" is how often the button was activated, followed by what the call said when it gave up.
local answers: { [string]: string } = {}
tart.state.clicks = answers
local GuiService = game:GetService("GuiService")
local UserInputService = game:GetService("UserInputService")
local player = game:GetService("Players").LocalPlayer
local playerGui = player:WaitForChild("PlayerGui")
-- An earlier pinch can have zoomed into first person, where the game itself locks the mouse.
local nearest = player.CameraMinZoomDistance
player.CameraMinZoomDistance = 10

local function untilTrue(seconds: number, isTrue: () -> boolean)
	local deadline = os.clock() + seconds
	while not isTrue() and os.clock() < deadline do
		task.wait()
	end
end
untilTrue(2, function()
	local camera: any = workspace.CurrentCamera
	return (camera.CFrame.Position - camera.Focus.Position).Magnitude > 9 and UserInputService.MouseBehavior ~= Enum.MouseBehavior.LockCenter
end)

local function make(class: string, parent: any, x: number, y: number, width: number, height: number, more: { [string]: any }?): any
	local made: any = Instance.new(class)
	made.Position, made.Size = UDim2.fromOffset(x, y), UDim2.fromOffset(width, height)
	for key, value in more or {} :: any do
		made[key] = value
	end
	made.Parent = parent
	return made
end

local function case(name: string, build: (gui: any) -> any, act: ((button: any) -> ())?, screen: { [string]: any }?)
	local gui: any = Instance.new("ScreenGui")
	gui.Name, gui.DisplayOrder = "LiveClicks", 1000
	for key, value in screen or {} :: any do
		gui[key] = value
	end
	gui.Parent = playerGui
	local button = build(gui)
	local count = 0
	button.Activated:Connect(function() count += 1 end)
	tart.Drawn(2)
	local before = #input.problems
	local ok, problem = pcall(act or function() input:Click(button) end, button)
	local said = if ok then table.concat(input.problems, " / ", before + 1) else `raised {problem}`
	if said == "" then
		untilTrue(0.15, function() return count > 0 end)
		-- A second press would come with the next frame.
		tart.Drawn(1)
	end
	answers[name] = if said == "" then tostring(count) else `{count}: {said}`
	-- What went wrong here is the answer, so it isn't the timeline's too.
	for index = #input.problems, before + 1, -1 do
		input.problems[index] = nil
	end
	UserInputService.MouseBehavior = Enum.MouseBehavior.Default
	gui:Destroy()
end

local function small(gui: any): any return make("TextButton", gui, 400, 4, 80, 20) end
local function low(gui: any): any return make("TextButton", gui, 400, 200, 80, 20) end
local function middle(button: any): (number, number)
	local at = button.AbsolutePosition + button.AbsoluteSize / 2
	return at.X, at.Y
end

case("coreInsets", small)
case("ignoreInset", low, nil, { IgnoreGuiInset = true })
case("noInsets", low, nil, { ScreenInsets = Enum.ScreenInsets.None })
case("touch", small, function(button) input:Touch(button) end)
case("rawNumbers", low, function(button) input:Click(middle(button)) end)
case("addedInset", low, function(button)
	local x, y = middle(button)
	local corner = GuiService:GetInsetArea(Enum.ScreenInsets.None).Min
	input:Click(x - corner.X, y - corner.Y)
end)
-- Clicked in the frame that brings it up, and how long Studio takes to find it there.
case("justShown", function(gui)
	local button = low(gui)
	button.Visible = false
	return button
end, function(button)
	button.Visible = true
	input.Click(button)
end)
case("uncovered", low, function(button)
	local shade = make("Frame", button.Parent, 300, 100, 300, 200, { Active = true, ZIndex = 5 })
	tart.Drawn(2)
	task.delay(0.3, shade.Destroy, shade)
	input.Click(button)
end)
do
	local slowest, frames = 0, 0
	for _ = 1, 20 do
		local gui = Instance.new("ScreenGui")
		gui.DisplayOrder, gui.Parent = 1000, playerGui
		local button = low(gui)
		local at, started, waited = button.AbsolutePosition + button.AbsoluteSize / 2, os.clock(), 0
		while not table.find(playerGui:GetGuiObjectsAtPosition(at.X, at.Y), button) and os.clock() - started < 5 do
			task.wait()
			waited += 1
			at = button.AbsolutePosition + button.AbsoluteSize / 2
		end
		slowest, frames = math.max(slowest, os.clock() - started), math.max(frames, waited)
		gui:Destroy()
	end
	answers.found = `{math.ceil(slowest * 1000)} ms, {frames} frames at most`
end
case("scaled", function(gui)
	local button = low(gui)
	Instance.new("UIScale", button).Scale = 0.5
	return button
end)
case("rotated", function(gui)
	return make("TextButton", make("Frame", gui, 300, 100, 300, 200, { Rotation = 40 }), 200, 10, 80, 20, { Rotation = 25 })
end)
case("halfScrolled", function(gui)
	local list = make("ScrollingFrame", gui, 300, 100, 200, 100, { CanvasSize = UDim2.fromOffset(0, 600), CanvasPosition = Vector2.new(0, 50) })
	return make("TextButton", list, 0, 135, 150, 60)
end)
case("scrolledAway", function(gui)
	return make("TextButton", make("ScrollingFrame", gui, 300, 100, 200, 100, { CanvasSize = UDim2.fromOffset(0, 600) }), 0, 400, 150, 30)
end)
case("covered", low, function(button)
	make("Frame", button.Parent, 300, 100, 300, 200, { Active = true, ZIndex = 5, Name = "Shade" })
	tart.Drawn(2)
	input:Click(button)
end)
case("seenThrough", low, function(button)
	make("Frame", button.Parent, 300, 100, 300, 200, { ZIndex = 5 })
	tart.Drawn(2)
	input:Click(button)
end)
-- By numbers, since by name this is refused: 1 means Tart may let a click through a button with Active = false.
case("underInactiveButton", low, function(button)
	make("TextButton", button.Parent, 300, 100, 300, 200, { Active = false, ZIndex = 5 })
	tart.Drawn(2)
	local x, y = middle(button)
	local corner = GuiService:GetInsetArea(Enum.ScreenInsets.None).Min
	input:Click(x - corner.X, y - corner.Y)
end)
case("inactive", low, function(button)
	button.Active = false
	input:Click(button)
end)
case("inDisabledFrame", function(gui)
	return make("TextButton", make("Frame", gui, 300, 100, 300, 200, { Interactable = false }), 100, 100, 80, 20)
end)
case("lockedModal", low, function(button)
	button.Modal = true
	UserInputService.MouseBehavior = Enum.MouseBehavior.LockCenter
	tart.Drawn(2)
	input:Click(button)
end)
case("locked", low, function(button)
	UserInputService.MouseBehavior = Enum.MouseBehavior.LockCenter
	tart.Drawn(2)
	input:Click(button)
end)
player.CameraMinZoomDistance = nearest
