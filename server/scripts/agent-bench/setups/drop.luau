--!strict

-- A platform that takes another height every time the game runs, and a cube above it that isn't there until somebody adds it.

local platform = Instance.new("Part")
platform.Name = "Platform"
platform.Size = Vector3.new(24, 2, 24)
platform.CFrame = CFrame.new(120, 1, 120)
platform.Anchored = true
platform.Parent = workspace

local lift = Instance.new("Script")
lift.Name = "Lift"
lift.Source = ARGS.source
lift.Parent = game:GetService("ServerScriptService"):WaitForChild("Game")
return "ready"
