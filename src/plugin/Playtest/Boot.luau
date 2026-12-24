--!strict

-- Changes scripts inside a playtest's own copy of the game, before the game runs them. The edit place is
-- never written to, so there's nothing to restore and no crash, save or sync can leave a change behind.
--
-- What to change travels in the playtest's own launch arguments, because asking the edit window for it
-- takes a frame and the game doesn't wait. Only the server does this: clients get their scripts from it.
--
-- Whether this runs before the game's scripts is Studio's choice, so it's checked rather than assumed.
-- Each changed script checks in when its changed copy runs, and Lib/Invokes.luau names those that didn't.

local RunService = game:GetService("RunService")

local Host = require(script.Parent.Parent.Exec.Host)
local InvokeRewrite = require(script.Parent.InvokeRewrite)
local LuauLexer = require(script.Parent.Parent.Lib.LuauLexer)
local Query = require(script.Parent.Parent.Lib.Query)

export type Patch = {
	-- As GetFullName gives it.
	path: string,
	-- What the edit place holds, so a different script with the same path is never changed.
	before: string,
	source: string,
}

export type Plan = { patches: { Patch }?, watchInvokes: boolean? }

export type Changed = { id: number, path: string, onServer: boolean, onClient: boolean }

export type Report = { changed: { Changed }, handlers: number, notCovered: { string } }

local Boot = {}

-- Where changed scripts check in, in the _G of the VM they run in.
local RAN = "__GIZMO_Ran"

local CHECK_IN = `pcall(function() local ran = rawget(_G, "{RAN}") or \{} rawset(_G, "{RAN}", ran) ran[%d] = true end); `

local report: Report? = nil

local function checkingIn(source: string, id: number): string?
	local lexed = LuauLexer.Lex(source, 1)
	local first = if lexed then lexed.tokens[1] else nil
	if not first then return nil end
	return string.sub(source, 1, first.start - 1) .. string.format(CHECK_IN, id) .. string.sub(source, first.start)
end

-- A copy that returns before its first statement compiles in full and runs nothing.
local function whyNotCompiled(source: string): string?
	local probe: any = Host.NewScript("ModuleScript", `do return 0 end {source}`)
	probe.Parent = Host.Scratch()
	local ok, problem = pcall(require :: any, probe)
	probe:Destroy()
	return if ok then nil else tostring(problem)
end

function Boot.Apply(plan: Plan): Report
	local result: Report = { changed = {}, handlers = 0, notCovered = {} }
	local function leave(what: string)
		table.insert(result.notCovered, what)
	end

	local given: { Patch } = plan.patches or {}
	local patches: { [string]: { Patch } } = {}
	local used: { [Patch]: boolean } = {}
	for _, patch in given do
		patches[patch.path] = patches[patch.path] or {}
		table.insert(patches[patch.path], patch)
	end

	for _, instance in Query.Find(nil, "LuaSourceContainer") do
		local path = instance:GetFullName()
		local readable, source = pcall(function(): any
			return (instance :: any).Source
		end)
		if not readable or type(source) ~= "string" then
			leave(`{path}: its source can't be read`)
			continue
		end

		local wanted: string? = nil
		for _, patch in patches[path] or ({} :: { Patch }) do
			if patch.before == source then
				wanted = patch.source
				used[patch] = true
			end
		end

		local change: Changed = { id = #result.changed + 1, path = path, onServer = false, onClient = false }
		local handlers = 0
		if plan.watchInvokes and InvokeRewrite.Mentions(wanted or source) then
			if instance:GetActor() then
				leave(`{path}: runs in an Actor, whose VM nothing here can read`)
			else
				local rewritten = InvokeRewrite.Rewrite(wanted or source)
				for _, skipped in rewritten.skipped do
					leave(`{path}:{skipped.line}: {skipped.reason}`)
				end
				if rewritten.source then
					wanted = rewritten.source
					handlers = #rewritten.sites
					for _, site in rewritten.sites do
						if site.callback == "OnServerInvoke" then change.onServer = true else change.onClient = true end
					end
				end
			end
		end
		if not wanted then continue end

		local final = checkingIn(wanted, change.id)
		local problem = if final then whyNotCompiled(final) else "it has no code"
		if not problem then
			local written, refusal = pcall(function()
				(instance :: any).Source = final
			end)
			problem = if written then nil else tostring(refusal)
		end
		if problem then
			leave(`{path}: left as it was, since the changed copy failed: {problem}`)
			continue
		end
		result.handlers += handlers
		table.insert(result.changed, change)
	end

	for _, patch in given do
		if not used[patch] then leave(`{patch.path}: the playtest has no such script with the source this was made from`) end
	end
	report = result
	return result
end

-- Call this first, before anything that yields. Where Studio says it's the edit place, nothing is written.
function Boot.Start()
	if not RunService:IsServer() then return end
	local service: any = game:GetService("StudioTestService")
	local ok, arguments = pcall(service.GetTestArgs, service)
	local ours = if ok and type(arguments) == "table" then arguments.gizmo else nil
	local plan = if type(ours) == "table" then ours.boot else nil
	if type(plan) ~= "table" then return end
	if RunService:IsEdit() then
		report = { changed = {}, handlers = 0, notCovered = { "every script: Studio still called this the edit place when Gizmo loaded" } }
		return
	end
	Boot.Apply(plan)
end

-- What this playtest's server changed as it started, or nil when it was asked for nothing.
function Boot.Report(): Report?
	return report
end

return Boot
