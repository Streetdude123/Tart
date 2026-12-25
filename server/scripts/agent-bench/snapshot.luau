--!strict

-- Posts what the place holds to the harness: every instance with the properties a task may change. Runs in edit.

local HttpService = game:GetService("HttpService")

local SERVICES = { "Workspace", "ReplicatedFirst", "ReplicatedStorage", "ServerScriptService", "ServerStorage", "StarterGui", "StarterPack", "StarterPlayer" }
local READ = {
	BasePart = { "CFrame", "Size", "Anchored", "Color" },
	GuiObject = { "Position", "Size", "AnchorPoint", "ZIndex", "Visible", "LayoutOrder" },
	TextLabel = { "Text", "TextSize" },
	TextButton = { "Text", "TextSize" },
	ScreenGui = { "Enabled", "ZIndexBehavior", "ResetOnSpawn" },
	UISizeConstraint = { "MinSize", "MaxSize" },
	LuaSourceContainer = { "Source" },
	WeldConstraint = { "Part0", "Part1" },
	PointLight = { "Range", "Brightness" },
}

local function plain(value: any): any
	local kind = typeof(value)
	if kind == "CFrame" then return { value:GetComponents() } end
	if kind == "Vector3" then return { value.X, value.Y, value.Z } end
	if kind == "Vector2" then return { value.X, value.Y } end
	if kind == "UDim2" then return { value.X.Scale, value.X.Offset, value.Y.Scale, value.Y.Offset } end
	if kind == "Color3" then return { value.R, value.G, value.B } end
	if kind == "EnumItem" then return value.Name end
	-- Where a part is tells it from another of the same name.
	if kind == "Instance" then return if value:IsA("BasePart") then { value.CFrame:GetComponents() } else value:GetFullName() end
	return value
end

local function read(instance: any, name: string): any
	if name ~= "Source" then return instance[name] end
	-- An edit made through the script editor can reach Source later.
	local ok, text = pcall(function(): string return game:GetService("ScriptEditorService"):GetEditorSource(instance) end)
	return if ok then text else instance.Source
end

local rows: { any } = {}
local function visit(parent: Instance, path: string)
	local seen: { [string]: number } = {}
	for _, child in parent:GetChildren() do
		if child:IsA("Terrain") or child:IsA("Camera") then continue end
		local count = (seen[child.Name] or 0) + 1
		seen[child.Name] = count
		local own = `{path}.{child.Name}{if count > 1 then `#{count}` else ""}`
		local properties: { [string]: any } = {}
		for className, names in READ do
			if not child:IsA(className) then continue end
			for _, name in names do
				properties[name] = plain(read(child, name))
			end
		end
		table.insert(rows, { path = own, className = child.ClassName, properties = properties, attributes = HttpService:JSONEncode(child:GetAttributes()) })
		visit(child, own)
	end
end
for _, name in SERVICES do
	visit(game:GetService(name), name)
end

HttpService:RequestAsync({ Url = ARGS.url, Method = "POST", Body = HttpService:JSONEncode({ event = "snapshot", fields = { rows = rows } }) })
return #rows
