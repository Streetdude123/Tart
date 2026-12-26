--!strict

local TweenService = game:GetService("TweenService")

local show = game:GetService("ReplicatedStorage"):WaitForChild("Remotes"):WaitForChild("ShowBeacon") :: RemoteEvent

show.OnClientEvent:Connect(function(lamp: BasePart, seconds: number)
	local camera = workspace.CurrentCamera :: Camera
	camera.CameraType = Enum.CameraType.Scriptable
	local outward = (lamp.Position * Vector3.new(1, 0, 1)).Unit
	local at = CFrame.lookAt(lamp.Position - outward * 28 + Vector3.new(0, 4, 0), lamp.Position)
	TweenService:Create(camera, TweenInfo.new(0.8), { CFrame = at }):Play()
	task.wait(seconds)
	camera.CameraType = Enum.CameraType.Custom
end)
