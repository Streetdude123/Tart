local RunService = game:GetService("RunService")
local player = game:GetService("Players").LocalPlayer
return {
	name = game.Name,
	server = RunService:IsServer(),
	client = RunService:IsClient(),
	player = if player then player.Name else nil,
}
