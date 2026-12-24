--!strict

-- Starts a playtest that runs different Source in some scripts, for try_scripts.
--
-- This writes to the edit place, because nothing else can change what a test runs from its first line: Studio
-- copies the place as the test starts, and Tart's plugin loads in the test after the game's scripts do. So the
-- write is kept as short as the copy, and undoable by itself: each replacement carries the text it replaced
-- (Original.luau) and a tag that finds it, and Recover puts back whatever a crash left behind.

local CollectionService = game:GetService("CollectionService")

local Original = require(script.Parent.Original)
local Scope = require(script.Parent.Parent.Exec.Scope)
local Session = require(script.Parent.Session)
local Steps = require(script.Parent.Parent.Exec.Steps)

local TAG = "TartReplaced"

local Swap = {}

export type Replacement = { instance: Instance, source: string }

-- Reads each script once so the caller gets the text to build a replacement from, and the exact
-- text to restore.
function Swap.ReadSource(instance: Instance): (string?, string?)
	if not instance:IsA("LuaSourceContainer") then
		return nil, `{instance:GetFullName()} is a {instance.ClassName}, not a script`
	end
	local readable, source = pcall(function()
		return (instance :: any).Source
	end)
	if not readable or type(source) ~= "string" then
		return nil, `couldn't read {instance:GetFullName()} -- allow script injection for Tart in Plugin Management`
	end
	return source, nil
end

-- Puts back every script a replacement was left in. Returns their names, and what couldn't be put back.
-- Edit session only.
function Swap.Recover(): ({ string }, string?)
	local recovered: { string } = {}
	local stuck: { string } = {}
	local edited: { string } = {}
	for _, instance: any in CollectionService:GetTagged(TAG) do
		local source, why = Swap.ReadSource(instance)
		local original = if source then Original.Read(source) else nil
		local ok = pcall(function()
			if original then instance.Source = original end
		end)
		if why or not ok then
			table.insert(stuck, instance:GetFullName())
			continue
		end
		if source and not original and Original.IsIn(source) then
			table.insert(edited, instance:GetFullName())
			continue
		end
		CollectionService:RemoveTag(instance, TAG)
		if original then table.insert(recovered, instance:GetFullName()) end
	end
	local problems: { string } = {}
	if #stuck > 0 then table.insert(problems, `Studio wouldn't take back the original Source of {table.concat(stuck, ", ")}`) end
	if #edited > 0 then
		table.insert(problems, `{table.concat(edited, ", ")} still runs a replacement, because its end was edited before the original was put back`)
	end
	if #problems == 0 then return recovered, nil end
	return recovered, `{table.concat(problems, ". ")}. The original is in the TART_ORIGINAL comment at the end of each`
end

local function putBack(): string?
	local _, problem = Swap.Recover()
	return problem
end

-- Returns once the test's own copy of the place exists, or once it's clear there won't be one.
local function untilCopied(): string?
	local linked, settled = false, false
	local problem: string? = nil
	local connection: RBXScriptConnection? = nil
	-- The first sign of a new test in this window, well before its server reaches Tart's.
	pcall(function()
		connection = (game:GetService("PluginConnectionService" :: any) :: any).Connected:Connect(function(link: any)
			if link.Type == (Enum :: any).PluginConnectionTargetType.Test then linked = true end
		end)
	end)
	Scope.Task.spawn(function()
		problem = Session.Await(0)
		settled = true
	end)
	while not linked and not settled do
		task.wait()
	end
	if connection then connection:Disconnect() end
	return problem
end

-- Writing Source could lose what the person has typed but Studio hasn't taken over into it.
local function hasUnsavedEdits(instance: Instance, source: string): boolean
	local readable, shown = pcall(function(): string
		return (game:GetService("ScriptEditorService") :: any):GetEditorSource(instance)
	end)
	return readable and string.gsub(shown, "\r\n", "\n") ~= string.gsub(source, "\r\n", "\n")
end

local function start(replacements: { Replacement }, players: number): (string?, boolean)
	-- The second one would keep the first as its original, and that is what would be put back.
	local given: { [Instance]: boolean } = {}
	for _, replacement in replacements do
		if given[replacement.instance] then return `{replacement.instance:GetFullName()} is given twice`, false end
		given[replacement.instance] = true
	end

	local restarted = false
	if Session.IsRunning() then
		local failure: string? = Session.Stop()
		if failure then
			return failure, false
		end
		restarted = true
	end
	-- Whatever an earlier crash left is the wrong text to keep as an original.
	local left = putBack()
	if left then return left, restarted end
	-- One step for the replacement and the original's return, so no Ctrl+Z stops in between. Begun first, it ends last.
	local first: Replacement? = replacements[1]
	local endStep = if first then Steps.Whole(`try_scripts {first.instance.Name}`) else nil
	local restore = Scope.Owe(putBack)

	-- Before anything is written.
	local texts: { string } = {}
	for index, replacement in replacements do
		local instance = replacement.instance
		local current, why = Swap.ReadSource(instance)
		local isUnsaved = current ~= nil and hasUnsavedEdits(instance, current)
		local carried: string? = nil
		local excess: string? = nil
		if current and not isUnsaved then carried, excess = Original.Attach(replacement.source, current) end
		if isUnsaved then
			why = `{instance:GetFullName()} has edits in the script editor that aren't in its Source, so it wasn't touched. Ask the user to commit or discard them`
		elseif current and not carried then
			why = `{instance:GetFullName()} can't be replaced and safely put back: {excess}. Nothing was changed`
		end
		if not carried then return restore() or why, restarted end
		texts[index] = carried
	end
	for index, replacement in replacements do
		local instance: any = replacement.instance
		local written = pcall(function()
			CollectionService:AddTag(instance, TAG)
			instance.Source = texts[index]
		end)
		if not written then
			left = restore()
			return left or `couldn't write {instance:GetFullName()}`, restarted
		end
	end

	local failure = Session.Start(math.clamp(players, 1, 8))
	if not failure and #replacements > 0 then failure = untilCopied() end
	left = restore()
	if endStep then endStep() end
	Session.EndIfCancelled()
	if left or failure then return left or failure, restarted end

	local problem = Session.Await(0)
	Session.EndIfCancelled()
	return if problem then `the server never came up ({problem})` else nil, restarted
end

local isStarting = false

-- Returns what went wrong, and whether a playtest that was already running had to be stopped.
function Swap.Start(replacements: { Replacement }, players: number): (string?, boolean)
	-- A second start would put back the first one's replacements before its test has copied them.
	if isStarting then return "another call is starting a playtest; try again once it is up", false end
	isStarting = true
	local finish = Scope.Owe(function()
		isStarting = false
	end)
	local failure, restarted = start(replacements, players)
	finish()
	return failure, restarted
end

return Swap
