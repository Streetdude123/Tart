-- Waits for the camera to stop, then says everything a capture might disturb.
local function read(): ({ number }, string)
	local camera = workspace.CurrentCamera
	return { camera.CFrame:GetComponents() }, `{camera.CameraType.Name}, fov {math.round(camera.FieldOfView * 100) / 100}`
end
local function moved(a: { number }, b: { number }): number
	local most = 0
	for index, value in a do
		most = math.max(most, math.abs(value - b[index]))
	end
	return most
end
local deadline = os.clock() + 4
local pose, lens = read()
repeat
	task.wait(0.25)
	local previous = pose
	pose, lens = read()
until moved(previous, pose) < 0.001 or os.clock() > deadline

local hidden = {}
local player = game:GetService("Players").LocalPlayer
for _, gui in player:WaitForChild("PlayerGui"):GetChildren() do
	if gui:IsA("LayerCollector") and not gui.Enabled then
		table.insert(hidden, gui.Name)
	end
end
local viewport = workspace.CurrentCamera.ViewportSize
return { pose = pose, lens = lens, hidden = hidden, width = viewport.X, height = viewport.Y }
