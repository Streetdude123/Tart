-- What an undo leaves as it was, of changes an agent may make: what sets it, and what reads it. Naming ChangeHistoryService keeps Tart's own recording out of the way.
local History = game:GetService("ChangeHistoryService")
local home = Instance.new("Folder")
home.Name = "LiveUndoKinds"
home.Parent = game:GetService("ServerStorage")

local function add(name, parent)
	local part = Instance.new("Part")
	part.Name = name
	part.Parent = parent or home
	return part
end
local steps = 0
local function record(change)
	steps += 1
	local name = "Live undo kind " .. steps
	local id = History:TryBeginRecording(name)
	local ok, problem = pcall(change)
	History:FinishRecording(id, Enum.FinishRecordingOperation.Commit)
	if not ok then error(problem) end
	return name
end
local function nothing() end
local function top()
	local can, name = History:GetCanUndo()
	return if can then name else nil
end

local Lighting, terrain = game:GetService("Lighting"), workspace.Terrain
local far = CFrame.new(3000, 3000, 3000)
local region = Region3.new(far.Position - Vector3.one * 4, far.Position + Vector3.one * 4):ExpandToGrid(4)
local model = Instance.new("Model")
model.Parent = home
local inModel = add("Part", model)
model.PrimaryPart = inModel
local folder = add("Holder")
local kinds = {
	attribute = { function() folder:SetAttribute("Live", 1) end, function() return folder:GetAttribute("Live") end },
	tag = { function() folder:AddTag("LiveUndoTag") end, function() return folder:HasTag("LiveUndoTag") end },
	name = { function() folder.Name = "Renamed" end, function() return folder.Name end },
	archivable = { function() folder.Archivable = false end, function() return folder.Archivable end },
	service = { function() Lighting.ClockTime = (Lighting.ClockTime + 3) % 24 end, function() return Lighting.ClockTime end },
	workspace = { function() workspace.Gravity += 7 end, function() return workspace.Gravity end },
	pivot = { function() model:PivotTo(far) end, function() return inModel.Position end },
	scale = { function() model:ScaleTo(2) end, function() return `{model:GetScale()} {inModel.Size}` end },
	terrain = { function() terrain:FillBlock(far, Vector3.one * 8, Enum.Material.Grass) end, function()
		return terrain:ReadVoxels(region, 4)[1][1][1]
	end },
	waterColor = { function() terrain.WaterColor = Color3.new(1, 0, 0) end, function() return terrain.WaterColor end },
	materialColor = { function() terrain:SetMaterialColor(Enum.Material.Grass, Color3.new(1, 0, 0)) end, function() return terrain:GetMaterialColor(Enum.Material.Grass) end },
}
local kept = {}
for kind, each in kinds do
	local set, read = each[1], each[2]
	record(nothing)
	local ok, problem = pcall(function()
		local before = tostring(read())
		local name = record(set)
		local isSet = tostring(read()) ~= before
		if top() == name then History:Undo() end
		task.wait()
		if not isSet or tostring(read()) ~= before then table.insert(kept, if isSet then kind else kind .. " (never changed)") end
	end)
	if not ok then table.insert(kept, `{kind} ({problem})`) end
end
terrain:FillBlock(far, Vector3.one * 8, Enum.Material.Air)
table.sort(kept)
home:Destroy()
return if #kept > 0 then table.concat(kept, ", ") else "none"
