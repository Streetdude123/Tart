-- On a client: sends each kind of input and looks at the game on the very next line, with no wait between.
-- Returns what was wrong, and how long each call took at most.
local wrong: { [string]: string } = {}
local slowest: { [string]: number } = {}
local GuiService = game:GetService("GuiService")
local RunService = game:GetService("RunService")
local UserInputService = game:GetService("UserInputService")
local player = game:GetService("Players").LocalPlayer
-- An earlier pinch can have zoomed into first person, where the game itself locks the mouse.
local nearest = player.CameraMinZoomDistance
player.CameraMinZoomDistance = 10
tart.OnEnd(function() player.CameraMinZoomDistance = nearest end)

local gui: any = Instance.new("ScreenGui")
gui.Name, gui.DisplayOrder = "LiveInput", 1000
tart.OnEnd(gui)
local function make(class: string, x: number): any
	local made: any = Instance.new(class)
	made.Position, made.Size, made.Parent = UDim2.fromOffset(x, 200), UDim2.fromOffset(80, 40), gui
	return made
end
local button, other, box = make("TextButton", 200), make("TextButton", 400), make("TextBox", 600)
box.Text = ""
gui.Parent = player:WaitForChild("PlayerGui")

local pressed, wheel, touchesDown, touchesUp = 0, 0, 0, 0
local releasedAt: Vector3? = nil
-- What a game that looks once per frame, instead of listening, has seen held.
local polledKey, polledButton = false, false
local mouse = Enum.UserInputType.MouseButton1
for _, connection in {
	button.Activated:Connect(function() pressed += 1 end),
	UserInputService.InputChanged:Connect(function(change: InputObject)
		if change.UserInputType == Enum.UserInputType.MouseWheel then wheel += 1 end
	end),
	UserInputService.InputEnded:Connect(function(ended: InputObject)
		if ended.UserInputType == mouse then releasedAt = ended.Position end
	end),
	UserInputService.TouchStarted:Connect(function() touchesDown += 1 end),
	UserInputService.TouchEnded:Connect(function() touchesUp += 1 end),
	RunService.RenderStepped:Connect(function()
		polledKey = polledKey or UserInputService:IsKeyDown(Enum.KeyCode.T)
		polledButton = polledButton or UserInputService:IsMouseButtonPressed(mouse)
	end),
} do
	tart.OnEnd(connection)
end
task.wait(0.5)

local function middle(target: any): Vector2
	return target.AbsolutePosition + target.AbsoluteSize / 2
end
local round = 0
local function check(name: string, send: () -> (), look: () -> (boolean, any))
	-- So that calls start at every point between two drawn frames.
	for _ = 1, round % 4 do
		task.wait()
	end
	local startedAt = os.clock()
	send()
	local took = os.clock() - startedAt
	local isRight, found = look()
	slowest[name] = math.max(slowest[name] or 0, took)
	if not isRight and not wrong[name] then wrong[name] = `round {round}: {found}` end
end

for each = 1, ARGS.rounds do
	round = each
	pressed, wheel, touchesDown, touchesUp, releasedAt, polledKey, polledButton = 0, 0, 0, 0, nil, false, false
	check("Hold", function() input:Hold("T") end, function()
		return UserInputService:IsKeyDown(Enum.KeyCode.T), "the key isn't down"
	end)
	check("Release", function() input:Release("T") end, function()
		return not UserInputService:IsKeyDown(Enum.KeyCode.T), "the key is still down"
	end)
	polledKey = false
	check("Tap", function() input:Tap("T", 0) end, function()
		local isDown = UserInputService:IsKeyDown(Enum.KeyCode.T)
		return polledKey and not isDown, `polling saw it: {polledKey}, still down: {isDown}`
	end)
	check("Move", function() input:Move(other) end, function()
		local away = (UserInputService:GetMouseLocation() + GuiService:GetInsetArea(Enum.ScreenInsets.None).Min - middle(other)).Magnitude
		return away < 3, `the mouse is {away} px away`
	end)
	check("Click", function() input:Click(button) end, function()
		return pressed == 1 and polledButton, `pressed {pressed} times, polling saw it: {polledButton}`
	end)
	releasedAt = nil
	check("Drag", function() input:Drag(button, other) end, function()
		local at = releasedAt
		local away = if at then (Vector2.new(at.X, at.Y) - middle(other)).Magnitude else math.huge
		return away < 3, `let go {away} px away`
	end)
	check("Scroll", function() input:Scroll(other, -1) end, function()
		return wheel == 1, `the wheel turned {wheel} times`
	end)
	box.Text = ""
	box:CaptureFocus()
	check("Type", function() input:Type("hi") end, function()
		return box.Text == "hi", `the box says "{box.Text}"`
	end)
	box:ReleaseFocus()
	pressed = 0
	check("Touch", function() input:Touch(button) end, function()
		return touchesDown == 1 and touchesUp == 1 and pressed == 1, `{touchesDown} down, {touchesUp} up, pressed {pressed} times`
	end)
end
-- Left down on purpose, for the end of this code to let go of.
local root: any = player.Character.HumanoidRootPart
local stood = root.Position
tart.input.Hold("W")
task.wait(1)
local walked = (root.Position - stood).Magnitude
if walked < 5 then wrong.Walk = `W for a second moved the character {walked} studs` end
return { wrong = wrong, slowest = slowest }
