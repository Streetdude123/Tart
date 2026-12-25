--!strict

-- Puts scripts, remotes and the like where they are said to go.

for _, entry in ARGS.instances do
	local parent: Instance = game:GetService(entry.path[1])
	for depth = 2, #entry.path - 1 do
		local folder = parent:FindFirstChild(entry.path[depth])
		if not folder then
			local made = Instance.new("Folder")
			made.Name = entry.path[depth]
			made.Parent = parent
			folder = made
		end
		parent = folder :: Instance
	end
	local made: any = Instance.new(entry.className)
	made.Name = entry.path[#entry.path]
	if entry.source then made.Source = entry.source end
	made.Parent = parent
end
return "ready"
