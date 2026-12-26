--!strict

-- Makes the instances a task adds, scripts included: { in, class, name, props, children }, with plain lists for Vector3, CFrame and the like.

local function shaped(now: any, value: any): any
	local kind = typeof(now)
	if type(value) ~= "table" then return value end
	if kind == "Vector3" then return Vector3.new(value[1], value[2], value[3]) end
	-- x, y, z and then degrees: about y alone, or about x, y and z.
	if kind == "CFrame" then
		local turn = if #value == 4 then { 0, value[4], 0 } else { value[4] or 0, value[5] or 0, value[6] or 0 }
		return CFrame.new(value[1], value[2], value[3]) * CFrame.fromEulerAnglesYXZ(math.rad(turn[1]), math.rad(turn[2]), math.rad(turn[3]))
	end
	if kind == "Vector2" then return Vector2.new(value[1], value[2]) end
	if kind == "UDim2" then return UDim2.new(value[1], value[2], value[3], value[4]) end
	if kind == "UDim" then return UDim.new(value[1], value[2]) end
	if kind == "Color3" then return Color3.fromRGB(value[1], value[2], value[3]) end
	error(`no idea how to make a {kind}`)
end

local function make(entry: any, parent: Instance)
	local made: any = Instance.new(entry.class)
	made.Name = entry.name or entry.class
	if made:IsA("BasePart") then
		made.Anchored = true
		made.TopSurface = Enum.SurfaceType.Smooth
		made.BottomSurface = Enum.SurfaceType.Smooth
	end
	-- Whatever turns or moves with its size goes after it.
	for pass = 1, 2 do
		for name, value in entry.props or {} do
			if (name == "CFrame") == (pass == 2) then made[name] = shaped(made[name], value) end
		end
	end
	for _, child in entry.children or {} do
		make(child, made)
	end
	made.Parent = parent
end

for _, entry in ARGS.tree do
	local parent: Instance = game:GetService(entry["in"][1])
	for depth = 2, #entry["in"] do
		parent = parent:FindFirstChild(entry["in"][depth]) :: Instance
	end
	make(entry, parent)
end
return "ready"
