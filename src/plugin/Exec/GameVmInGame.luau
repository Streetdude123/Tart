--!strict

-- Stands in for GameVm.luau in the running game, where the game's VM is right here.

local Deadline = require(script.Parent.Deadline)
local Failure = require(script.Parent.Failure)
local Path = require(script.Parent.Parent.Path)
local Scope = require(script.Parent.Scope)
local Snippet = require(script.Parent.Snippet)

local GameVm = { Snippet = Snippet.Run }

export type Options = { timeoutSeconds: number?, waitUntil: string?, format: string? }

function GameVm.Run(source: string, options: Options?): (boolean, string, any)
	local given: Options = options or {}
	local outcome = Snippet.Run({
		code = source,
		waitUntil = given.waitUntil,
		deadline = Deadline.Within(Scope.Deadline(), given.timeoutSeconds),
		format = given.format,
	})
	return outcome.ok, outcome.text or "", outcome.data
end

-- Reads the module the game holds, with whatever state it has built up by now. `path` is a dotted
-- DataModel path; `field` a dotted path inside the module's table, so one value costs one value.
function GameVm.Require(path: string, field: string?): (boolean, string, any)
	if type(path) ~= "string" or path == "" then
		return false, 'Require takes a dotted path, like "ReplicatedStorage.Modules.Combat"', nil
	end

	local module: any, why: string? = Path.ResolveRunning(path)
	if not module then return false, why :: string, nil end
	if module:GetActor() then
		return false, `{path} runs in an Actor, whose VM Gizmo can't reach; requiring it here would start a second copy`, nil
	end
	local ok: boolean, value: any = pcall(function(): any
		local current: any = (require :: any)(module)
		for key in string.gmatch(field or "", "[^%.]+") do
			if type(current) ~= "table" then error(`no {key} in {field}: its parent is a {typeof(current)}`, 0) end
			local item: any = current[key]
			if item == nil then item = current[tonumber(key)] end
			current = item
		end
		return current
	end)
	if not ok then
		return false, Failure.Text(value), nil
	end
	local outcome = Snippet.Answer(value)
	return outcome.ok, outcome.text or "", outcome.data
end

return GameVm
