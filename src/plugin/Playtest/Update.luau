--!strict

-- Puts into the place what changed in the files its window was opened with. The server compares the files and sends only
-- the scripts and folders that differ: see studio/place-changes.ts.
--
-- A script is touched only while it holds what Tart may have left there. Anything else is somebody's work, and stays.

local Steps = require(script.Parent.Parent.Exec.Steps)
local Swap = require(script.Parent.Swap)

local Update = {}

type State = { source: string?, runContext: number?, disabled: boolean? }
-- `path` goes from a service down, each step a name and a class. Without `to` it's gone from the files.
export type Change = { path: { { string } }, to: State?, from: { State } }

local function childOf(parent: Instance, name: string, className: string): (Instance?, string?)
	local found: Instance? = nil
	for _, child in parent:GetChildren() do
		if child.Name ~= name or child.ClassName ~= className then continue end
		if found then return nil, "there are several of that name" end
		found = child
	end
	return found, nil
end

local function find(path: { { string } }, steps: number): (Instance?, string?)
	local ok, at: any = pcall(game.GetService, game, path[1][2] :: any)
	if not ok then return nil, "it isn't in a service" end
	for index = 2, steps do
		local child, why = childOf(at, path[index][1], path[index][2])
		if not child then return nil, why end
		at = child
	end
	return at, nil
end

local function lines(source: string): string
	return (string.gsub(source, "\r\n", "\n"))
end

local function holds(instance: any, state: State): boolean
	if not state.source then return true end
	if lines(instance.Source) ~= lines(state.source) then return false end
	if not instance:IsA("BaseScript") then return true end
	return instance.RunContext.Value == (state.runContext or 0) and instance.Disabled == (state.disabled or false)
end

local function set(instance: any, state: State)
	if not state.source then return end
	if instance:IsA("BaseScript") then
		instance.RunContext = Enum.RunContext:FromValue(state.runContext or 0)
		instance.Disabled = state.disabled or false
	end
	if instance.Source ~= state.source then instance.Source = state.source end
end

-- Whether it did something, or why what is there stays.
local function make(change: Change): (boolean, string?)
	local path = change.path
	local instance: any, unsure = find(path, #path)
	if unsure then return false, unsure end
	if not instance then
		if not change.to then return false, nil end
		if #change.from > 0 then return false, "it isn't in the window any more" end
		local parent, why = find(path, #path - 1)
		if not parent then return false, why or "what it belongs in isn't in the window" end
		local made: any = Instance.new(path[#path][2] :: any)
		made.Name = path[#path][1]
		set(made, change.to)
		made.Parent = parent
		return true, nil
	end

	if change.to and holds(instance, change.to) then return false, nil end
	local isTarts = false
	for _, state in change.from do
		isTarts = isTarts or holds(instance, state)
	end
	if not isTarts then return false, "changed in the window" end
	if instance:IsA("LuaSourceContainer") and Swap.HasUnsavedEdits(instance, instance.Source) then return false, "it has edits in the script editor" end
	if change.to then
		set(instance, change.to)
		return true, nil
	end
	if #instance:GetChildren() > 0 then return false, "it is gone from the files, but holds something else in the window" end
	-- Not destroyed, so that an undo can bring it back.
	instance.Parent = nil
	return true, nil
end

-- `changes` has parents before their children. Returns how many were made, and what stays as it was and why.
function Update.Make(changes: { Change }): (number, { string })
	local updated = 0
	local kept: { string } = {}
	local function try(change: Change)
		local ok, did: any, why = pcall(make, change)
		if ok and did then updated += 1 end
		if ok and not why then return end
		local names: { string } = {}
		for _, step in change.path do
			table.insert(names, step[1])
		end
		table.insert(kept, `{table.concat(names, ".")} ({if ok then why else did})`)
	end
	local step = Steps.Begin("changes in the files")
	for _, change in changes do
		if change.to then try(change) end
	end
	-- A folder is empty only once what was in it is gone.
	for index = #changes, 1, -1 do
		if not changes[index].to then try(changes[index]) end
	end
	if step then step.Finish() end
	return updated, kept
end

return Update
