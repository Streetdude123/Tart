--!strict

-- What a player can be sent to: a place, something in the workspace, or its name or a prompt's words. Where it is, how big,
-- and what is between it and somewhere else.

local Players = game:GetService("Players")

local Thing = {}

export type Thing = {
	name: string,
	-- Nothing for a mere place.
	instance: Instance?,
	-- The prompt or ClickDetector it was named by.
	control: Instance?,
	-- Where to look, and what a prompt's distance is measured to.
	point: () -> Vector3,
	box: () -> (CFrame, Vector3),
}

local SEEN_THROUGH = 0.5
local MOST_HITS = 8
local MOST_NAMED = 5

local function placeOf(instance: any): CFrame
	if instance:IsA("Attachment") then return instance.WorldCFrame end
	return if instance:IsA("Model") then instance:GetPivot() else instance.CFrame
end

function Thing.Short(instance: Instance): string
	return (string.gsub(instance:GetFullName(), "^Workspace%.", ""))
end

-- The player's own, if it has one now.
function Thing.Root(): any?
	local character: any = Players.LocalPlayer.Character
	return character and character:FindFirstChild("HumanoidRootPart")
end

-- To cast a ray past `ignored`, and with `isSolid` past all that one can walk through.
function Thing.Past(ignored: { Instance }, isSolid: boolean): RaycastParams
	local parameters = RaycastParams.new()
	parameters.FilterType = Enum.RaycastFilterType.Exclude
	parameters.FilterDescendantsInstances = ignored
	parameters.RespectCanCollide = isSolid
	return parameters
end

function Thing.Of(instance: any): Thing
	local at: any = instance
	local control: Instance? = nil
	if at:IsA("Player") then
		at = at.Character
		if not at then error(`{instance.Name} has no character now`, 0) end
	elseif at:IsA("ProximityPrompt") or at:IsA("ClickDetector") then
		control = at
		at = at.Parent
	end
	if at and at:IsA("Folder") and control then at = at:FindFirstChildWhichIsA("BasePart", true) end
	if not at or not (at:IsA("BasePart") or at:IsA("Model") or at:IsA("Attachment")) then
		error(`{instance:GetFullName()} is a {instance.ClassName}, which has no place in the world`, 0)
	end
	if not at:IsDescendantOf(workspace) then
		error(`{instance:GetFullName()} isn't in this client's workspace. With StreamingEnabled it may be too far away to be there yet: walk to a position near it first`, 0)
	end
	local offset: CFrame?, size: Vector3? = nil, nil
	return {
		name = Thing.Short(control or at),
		instance = at,
		control = control,
		point = function(): Vector3
			-- The engine measures a prompt's distance to a model's primary part.
			if at:IsA("Model") then return if at.PrimaryPart then at.PrimaryPart.Position else at:GetBoundingBox().Position end
			return placeOf(at).Position
		end,
		box = function(): (CFrame, Vector3)
			if at:IsA("Model") then
				-- Without a primary part the pivot stays behind when the parts move.
				if not at.PrimaryPart then return at:GetBoundingBox() end
				if not offset then
					local frame, whole = at:GetBoundingBox()
					offset, size = at:GetPivot():ToObjectSpace(frame), whole
				end
				return at:GetPivot() * (offset :: CFrame), size :: Vector3
			end
			return placeOf(at), if at:IsA("BasePart") then at.Size else Vector3.zero
		end,
	}
end

-- Those that have a place in the world.
local function nearestFirst(instances: { any }): { any }
	local root = Thing.Root()
	local from: Vector3 = if root then root.Position else workspace.CurrentCamera.CFrame.Position
	local placed: { any }, away: { [any]: number }, order: { [any]: number } = {}, {}, {}
	for index, instance in instances do
		local ok, found = pcall(Thing.Of, instance)
		if not ok then continue end
		table.insert(placed, instance)
		away[instance], order[instance] = (found.point() - from).Magnitude, index
	end
	table.sort(placed, function(a: any, b: any): boolean
		return if away[a] ~= away[b] then away[a] < away[b] else order[a] < order[b]
	end)
	return placed
end

-- What a prompt says to a player: its action, and what it is on.
function Thing.Words(prompt: any): string
	return if prompt.ObjectText ~= "" then `{prompt.ActionText}, {prompt.ObjectText}` else prompt.ActionText
end

-- The nearest of what goes by these words, since that is the one a player would mean.
local function named(words: string, isUse: boolean): any
	local wanted = string.lower(words)
	local byWords: { any }, off: { any } = {}, {}
	local prompts: { any } = workspace:QueryDescendants("ProximityPrompt")
	for _, prompt in prompts do
		for _, said in { prompt.ActionText, prompt.ObjectText, Thing.Words(prompt) } do
			if string.lower(said) == wanted then
				table.insert(if prompt.Enabled then byWords else off, prompt)
				break
			end
		end
	end
	local found = nearestFirst(byWords)[1]
	if found then return found end
	local byName: { any } = {}
	-- Any other name is no selector.
	if string.find(words, "^[%a_][%w_]*$") then
		byName = workspace:QueryDescendants(`#{words}`)
	else
		for _, instance in workspace:GetDescendants() do
			if instance.Name == words then table.insert(byName, instance) end
		end
	end
	found = nearestFirst(byName)[1] or nearestFirst(off)[1]
	if found then return found end

	local said: { string } = {}
	for _, prompt in nearestFirst(prompts) do
		if prompt.Enabled then table.insert(said, `"{Thing.Words(prompt)}"`) end
		if #said == MOST_NAMED then break end
	end
	error(`no prompt says "{words}" and nothing in the workspace is named so`
		.. (if isUse or #said > 0 then `. Nearest prompts: {if #said > 0 then table.concat(said, ", ") else "none"}` else ""), 0)
end

-- `target` as a caller gave it.
function Thing.From(target: any, isUse: boolean?): Thing
	local kind = typeof(target)
	if kind == "string" then
		target = named(target, isUse == true)
		kind = "Instance"
	end
	if kind == "Instance" then return Thing.Of(target) end
	if kind == "CFrame" then target = target.Position end
	if kind ~= "CFrame" and kind ~= "Vector3" then
		error(`it wants a part, model, prompt, player, Vector3, or the words on a prompt, not {if target == nil then "nil" else kind}`, 0)
	end
	local at: Vector3 = target
	return {
		name = string.format("%.0f, %.0f, %.0f", at.X, at.Y, at.Z),
		point = function(): Vector3 return at end,
		box = function(): (CFrame, Vector3) return CFrame.new(at), Vector3.zero end,
	}
end

-- The place in or on it that is nearest to `from`.
function Thing.Nearest(thing: Thing, from: Vector3): Vector3
	local frame, size = thing.box()
	local inside = frame:PointToObjectSpace(from)
	local half = size / 2
	return frame:PointToWorldSpace(Vector3.new(
		math.clamp(inside.X, -half.X, half.X),
		math.clamp(inside.Y, -half.Y, half.Y),
		math.clamp(inside.Z, -half.Z, half.Z)
	))
end

-- What stands between two places, other than `thing` and the player. With `isView`, what one can see through doesn't count,
-- otherwise what one can walk through.
function Thing.Between(from: Vector3, to: Vector3, thing: Thing?, isView: boolean): Instance?
	local ignored: { Instance } = { Players.LocalPlayer.Character :: any }
	if thing and thing.instance then
		local own = thing.instance
		table.insert(ignored, if own:IsA("Attachment") then own.Parent :: Instance else own)
	end
	for _ = 1, MOST_HITS do
		local hit = workspace:Raycast(from, to - from, Thing.Past(ignored, not isView))
		if not hit then return nil end
		if not isView or (hit.Instance :: any).Transparency < SEEN_THROUGH then return hit.Instance end
		table.insert(ignored, hit.Instance)
	end
	return nil
end

-- What is in the way, with the prompt that may open it.
function Thing.Blocker(instance: Instance): string
	local at: any = instance
	for _ = 1, 3 do
		if not at or at == workspace then break end
		local prompt = at:FindFirstChildWhichIsA("ProximityPrompt", true)
		if prompt and (at:IsA("BasePart") or at:IsA("Model")) then
			return `{Thing.Short(instance)} is in the way, with the prompt "{Thing.Words(prompt)}"{if prompt.Enabled then "" else " (off)"}`
		end
		at = at.Parent
	end
	return `{Thing.Short(instance)} is in the way`
end

return Thing
