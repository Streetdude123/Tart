--!strict

-- A folder of packages, some inside others. MODULES says where each goes and how many lines it has.

local packages = Instance.new("Folder")
packages.Name = "Packages"
for _, entry in ARGS.modules do
	local parent: Instance = packages
	for depth = 1, #entry.path - 1 do
		parent = (parent :: any)[entry.path[depth]]
	end
	local made: any = Instance.new(entry.className)
	made.Name = entry.path[#entry.path]
	if entry.lines then
		local lines = { `-- {made.Name}`, "local exports = {}" }
		for line = 3, entry.lines - 1 do
			lines[line] = `exports.value{line} = {line * 7 % 101}`
		end
		lines[entry.lines] = "return exports"
		made.Source = table.concat(lines, "\n")
	end
	made.Parent = parent
end
packages.Parent = game:GetService("ReplicatedStorage")
return "ready"
