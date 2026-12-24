-- Does `input:Touch` reach a game the way a real finger does? Run it from Studio with no playtest open: pass the
-- file to execute as `luau`, with `code`
--   return (await gizmo.run_luau({ code: luau, format: "json", timeoutSeconds: 60 })).data.value
-- Pass: ok is true, problems is empty and the report has tapped=1 (the button), long=true, dragged=200 or
-- close to it, pinched above 1.5, and down=up. If only tapped is 0, buttons need the mouse path (input:Click).

local WATCH = [[
local UserInput = game:GetService("UserInputService")
local seen = { tapped = 0, down = 0, up = 0, long = false, dragged = 0, pinched = 0 }
gizmo.state.seen = seen
local gui = Instance.new("ScreenGui")
gui.Name, gui.IgnoreGuiInset = "GizmoTouchProbe", true
local button = Instance.new("TextButton")
button.Size, button.Position = UDim2.fromOffset(120, 120), UDim2.fromOffset(100, 200)
button.Parent = gui
gui.Parent = game:GetService("Players").LocalPlayer:WaitForChild("PlayerGui")
button.Activated:Connect(function() seen.tapped += 1 end)
local from = {}
UserInput.TouchStarted:Connect(function(touch) seen.down += 1 from[touch] = touch.Position end)
UserInput.TouchEnded:Connect(function(touch)
	seen.up += 1
	if from[touch] then seen.dragged = math.max(seen.dragged, (touch.Position - from[touch]).Magnitude) end
end)
UserInput.TouchLongPress:Connect(function() seen.long = true end)
UserInput.TouchPinch:Connect(function(_, scale) seen.pinched = math.max(seen.pinched, scale) end)
]]

local ok, text = gizmo.Tool("run_timeline", {
	players = 1,
	duration = 0.5,
	events = {
		{ at = 0, context = "client", blocking = true, code = WATCH },
		{
			at = 0.5,
			context = "client",
			blocking = true,
			code = [[
input:Touch({ 160, 260 })
input:Touch({ 500, 300 }, 1)
input:Touch({ 400, 300, 600, 300 }, 0.3)
input:Touch({ { 480, 300, 380, 300 }, { 520, 300, 620, 300 } }, 0.5)
ctx.problems = table.concat(input.problems, " | ")
local s = gizmo.state.seen
ctx.seen = `tapped={s.tapped} long={s.long} dragged={math.round(s.dragged)} pinched={s.pinched} down={s.down} up={s.up}`]],
		},
	},
	assertion = "return ctx.seen ~= nil",
})
return { ok = ok, text = text }
