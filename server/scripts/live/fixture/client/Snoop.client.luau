--!strict

local player = game:GetService("Players").LocalPlayer :: Player
local snoop: any = require(game:GetService("ReplicatedStorage"):WaitForChild("Snoop") :: ModuleScript)
snoop(player:WaitForChild("PlayerScripts"))
