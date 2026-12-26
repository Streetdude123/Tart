--!strict

local Analytics = require(script.Parent.Analytics)
local pinned = game:GetService("ReplicatedStorage"):WaitForChild("Remotes"):WaitForChild("Pinned") :: RemoteEvent

pinned.OnServerEvent:Connect(function(_: Player, readable: unknown)
	Analytics.send("notices", { readable = readable })
end)
