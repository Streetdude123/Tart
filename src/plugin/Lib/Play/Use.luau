--!strict

-- Uses a ProximityPrompt or a ClickDetector as a player would, and says why when it can't.

local GuiService = game:GetService("GuiService")
local Players = game:GetService("Players")
local ProximityPromptService = game:GetService("ProximityPromptService")
local UserInputService = game:GetService("UserInputService")

local Aim = require(script.Parent.Parent.Aim)
local Drawn = require(script.Parent.Parent.Parent.Exec.Drawn)
local Input = require(script.Parent.Parent.Input)
local Look = require(script.Parent.Look)
local Prompts = require(script.Parent.Prompts)
local Thing = require(script.Parent.Thing)
local Walk = require(script.Parent.Walk)

type Thing = Thing.Thing

-- Something that is on its way up can be used once it's there.
local COMING_UP_SECONDS = 1
-- The engine looks which prompts to show several times a second, and a slow window makes that longer.
local SHOWN_SECONDS = 1
-- Not the whole distance, since who walks doesn't stop to the inch.
local NEAR_ENOUGH = 0.8
local UP_CLOSE = 3
-- What a prompt may take to answer a key on top of its HoldDuration.
local ANSWER_SECONDS = 1.5
local HOVER_FRAMES = 2
local MOST_PRESSES = 3

local Use = {}

local function untilTrue(seconds: number, isTrue: () -> boolean): boolean
	local endsAt = os.clock() + seconds
	while not isTrue() do
		if os.clock() >= endsAt then return false end
		task.wait()
	end
	return true
end

local function rootOf(): Vector3
	local character: any = Players.LocalPlayer.Character
	local root = character and character:FindFirstChild("HumanoidRootPart")
	if not root then error("the player has no character now", 0) end
	return root.Position
end

local function distance(thing: Thing): number
	return (thing.point() - rootOf()).Magnitude
end

local function approach(thing: Thing, within: number, needsView: boolean)
	Walk.To({
		thing = thing,
		stand = math.min(2, within / 2),
		isReached = function(root: Vector3): boolean
			local point = thing.point()
			return (point - root).Magnitude <= within and not (needsView and Thing.Between(root, point, thing, true))
		end,
	})
end

-- What `inner` raises only counts if it matters later.
local function tried(inner: (...any) -> (), ...: any): string?
	local ok, problem = pcall(inner, ...)
	return if ok then nil else tostring(problem)
end

local function isShown(prompt: any): boolean
	return table.find(Prompts.Shown(), prompt) ~= nil
end

local function round(seconds: number): string
	return `{math.round(seconds * 10) / 10}`
end

local function whyNotShown(thing: Thing, prompt: any): string
	local point = thing.point()
	local away = distance(thing)
	if away > prompt.MaxActivationDistance then
		return string.format("out of range: %.1f studs away, and it shows within %.1f (MaxActivationDistance)", away, prompt.MaxActivationDistance)
	end
	if not Look.IsOnScreen(point) then return "it's off screen, where the engine shows no prompt" end
	if prompt.RequiresLineOfSight then
		local blocker = Thing.Between(workspace.CurrentCamera.CFrame.Position, point, thing, true)
		if blocker then return `the view of it is blocked by {Thing.Short(blocker)} (RequiresLineOfSight)` end
	end
	local others: { string } = {}
	for _, other: any in Prompts.Shown() do
		table.insert(others, `"{Thing.Words(other)}" on {other.KeyboardKeyCode.Name}`)
	end
	if #others > 0 then return `another prompt is shown instead: {table.concat(others, ", ")}` end
	return "the engine doesn't show it, though it is on and in range"
end

-- False when the prompt went away under the held key, though it is still on.
local function press(prompt: any): boolean
	local key: Enum.KeyCode = prompt.KeyboardKeyCode
	local isTriggered, isHeld, isLetGo, isHidden = false, false, false, false
	local instead: string? = nil
	local heldAt = 0
	local connections: { RBXScriptConnection } = {
		ProximityPromptService.PromptTriggered:Connect(function(which: any)
			if which == prompt then isTriggered = true else instead = Thing.Words(which) end
		end),
		prompt.PromptButtonHoldBegan:Connect(function()
			isHeld, heldAt = true, os.clock()
		end),
		prompt.PromptButtonHoldEnded:Connect(function() isLetGo = true end),
		prompt.PromptHidden:Connect(function() isHidden = true end),
	}
	local lasted = 0
	local ok, problem = pcall(function()
		Input.Hold(key.Name)
		untilTrue(prompt.HoldDuration + ANSWER_SECONDS, function(): boolean
			return isTriggered or isLetGo
		end)
		lasted = os.clock() - heldAt
		-- A hold that is through ends and triggers in the same frame, in that order.
		if isLetGo then untilTrue(0.2, function(): boolean return isTriggered end) end
		Input.Release(key.Name)
	end)
	for _, connection in connections do
		connection:Disconnect()
	end
	if not ok then error(problem, 0) end
	if isTriggered then return true end

	if isHeld and isHidden and prompt.Enabled then return false end
	if isHeld then
		local why = if prompt.Enabled then "the game let go of it" else "the game turned it off"
		error(`{key.Name} was held {round(lasted)}s of the {round(prompt.HoldDuration)}s it takes, then {why}`, 0)
	end
	if instead then error(`{key.Name} went to another prompt, "{instead}"`, 0) end
	local box = UserInputService:GetFocusedTextBox()
	if box then error(`{key.Name} was typed into {Aim.NameOf(box)}, which has the keyboard`, 0) end
	if GuiService.MenuIsOpen then error("Roblox's menu is open", 0) end
	return error(`{key.Name} was pressed and it didn't trigger`, 0)
end

-- Goes where the engine shows it, and turns the view to it.
local function bringUp(thing: Thing, prompt: any)
	local function isUp(): boolean
		return isShown(prompt)
	end
	if isUp() then return end
	local within = prompt.MaxActivationDistance * NEAR_ENOUGH
	if distance(thing) > within then
		local problem = tried(approach, thing, within, prompt.RequiresLineOfSight)
		if problem and distance(thing) > prompt.MaxActivationDistance then error(problem, 0) end
	end
	if not Look.IsOnScreen(thing.point()) then tried(Look.At, thing) end
	if untilTrue(SHOWN_SECONDS, isUp) then return end

	-- Of several in one place the engine shows the one nearest to the player and the middle of the view.
	tried(approach, thing, math.min(UP_CLOSE, within), prompt.RequiresLineOfSight)
	local problem = tried(Look.At, thing)
	if untilTrue(SHOWN_SECONDS, isUp) then return end
	error(if problem and not Look.IsOnScreen(thing.point()) then problem else whyNotShown(thing, prompt), 0)
end

local function usePrompt(thing: Thing, prompt: any)
	if not untilTrue(COMING_UP_SECONDS, function(): boolean return prompt.Enabled and ProximityPromptService.Enabled end) then
		error(if prompt.Enabled then "all prompts are off (ProximityPromptService.Enabled = false)" else "it is off (Enabled = false)", 0)
	end
	if prompt.MaxActivationDistance <= 0 then error("it can't be used by anybody: MaxActivationDistance = 0", 0) end
	if prompt.KeyboardKeyCode == Enum.KeyCode.Unknown then error("it has no key (KeyboardKeyCode = Unknown)", 0) end
	-- Just after a turn the camera can still be on its way round a wall, which takes the prompt away again.
	for _ = 1, MOST_PRESSES do
		bringUp(thing, prompt)
		if press(prompt) then return end
	end
	error(`it went away each time {prompt.KeyboardKeyCode.Name} was held, before the {round(prompt.HoldDuration)}s it takes were over`, 0)
end

-- What a click at a point of the full screen would land on, or nothing when that is the detector's own.
local function inTheWay(at: Vector2, target: any): string?
	local gui = Aim.Over(at)
	if gui then return Aim.NameOf(gui) end
	local ray = (workspace.CurrentCamera :: any):ViewportPointToRay(at.X, at.Y)
	local hit = workspace:Raycast(ray.Origin, ray.Direction * 1000)
	if hit and (hit.Instance == target or hit.Instance:IsDescendantOf(target)) then return nil end
	return if hit then Thing.Short(hit.Instance) else "nothing"
end

local function useDetector(thing: Thing, detector: any)
	local reach: number = detector.MaxActivationDistance
	if distance(thing) > reach * NEAR_ENOUGH then
		local problem = tried(approach, thing, reach * NEAR_ENOUGH, true)
		if problem and distance(thing) > reach then error(problem, 0) end
	end
	local camera: any = workspace.CurrentCamera
	local function spot(): Vector2
		local at = camera:WorldToViewportPoint(thing.point())
		return Vector2.new(math.round(at.X), math.round(at.Y))
	end
	local function isLocked(): boolean
		return UserInputService.MouseBehavior == Enum.MouseBehavior.LockCenter
	end
	-- A locked mouse clicks what is in the middle.
	if isLocked() or not Look.IsOnScreen(thing.point()) or inTheWay(spot(), detector.Parent) then
		local problem = tried(Look.At, thing)
		if problem and not Look.IsOnScreen(thing.point()) then error(problem, 0) end
	end
	local at = if isLocked() then camera.ViewportSize // 2 else spot()
	local blocker = inTheWay(at, detector.Parent)
	if blocker then error(`{blocker} is in front of it on screen`, 0) end

	local clicks = 0
	local connection = detector.MouseClick:Connect(function() clicks += 1 end)
	local ok, problem = pcall(function()
		-- It takes a click only once the mouse was seen over it.
		if not isLocked() then Input.Move(at.X, at.Y) end
		Drawn.Frames(HOVER_FRAMES)
		Input.Click(at.X, at.Y)
		untilTrue(SHOWN_SECONDS, function(): boolean return clicks > 0 end)
	end)
	connection:Disconnect()
	if not ok then error(problem, 0) end
	if clicks == 0 then
		error(string.format("it was clicked and didn't answer, from %.1f studs away (MaxActivationDistance = %.1f)", distance(thing), reach), 0)
	end
end

local function controlsIn(instance: Instance): { any }
	local found: { any } = {}
	for _, inside: any in instance:GetDescendants() do
		if inside:IsA("ProximityPrompt") or inside:IsA("ClickDetector") then table.insert(found, inside) end
	end
	return found
end

local function pick(thing: Thing): Thing
	if thing.control then return thing end
	local found = if thing.instance then controlsIn(thing.instance) else {}
	local on: { any } = {}
	for _, control in found do
		if control:IsA("ClickDetector") or control.Enabled then table.insert(on, control) end
	end
	if #on == 0 then on = found end
	if #on == 1 then return Thing.Of(on[1]) end
	if #on == 0 then error("it has no ProximityPrompt or ClickDetector", 0) end
	local said: { string } = {}
	for _, control in on do
		table.insert(said, if control:IsA("ClickDetector") then Thing.Short(control) else `"{Thing.Words(control)}"`)
	end
	return error(`it has several, so name one: {table.concat(said, ", ")}`, 0)
end

function Use.It(thing: Thing)
	local ok, problem = pcall(function()
		local chosen = pick(thing)
		thing = chosen
		local control: any = chosen.control
		if control:IsA("ClickDetector") then useDetector(chosen, control) else usePrompt(chosen, control) end
	end)
	if not ok then error(`{thing.name}: {problem}`, 0) end
end

return Use
