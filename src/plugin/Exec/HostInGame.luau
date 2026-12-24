--!strict

-- Stands in for Host.luau in the running game: asks the plugin for what only it may do.

local Scope = require(script.Parent.Scope)
local Wire = require(script.Parent.Wire)

local Host = {}

local plugin: BindableFunction? = nil

function Host.Connect(bindable: BindableFunction)
	plugin = bindable
end

-- `target` names the plugin module that has `method`.
function Host.Ask(target: string, method: string, ...: any): ...any
	local scope = Scope.Current()
	return Wire.Ask(plugin :: BindableFunction, if scope and scope.call then scope.call else "", target, method, ...)
end

-- Nowhere: a chunk in the DataModel is one the game's scripts can require.
function Host.Scratch(): Instance?
	return nil
end

function Host.NewScript(className: string, source: string): Instance
	return Host.Ask("Host", "NewScript", className, source)
end

function Host.UserId(): number?
	return Host.Ask("Host", "UserId")
end

-- The engine's own message names a capability, which nobody can grant a game script.
function Host.Explain(problem: string): string
	if not string.find(problem, "lacking capability Plugin", 1, true) then
		return problem
	end
	if string.find(problem, "write 'Source'", 1, true) then
		return `{problem}. Make the script with gizmo.Make("ModuleScript", \{ Source = ... \}, parent) instead`
	end
	if string.find(problem, "'Source'", 1, true) then
		return `{problem}. Read it with gizmo.Grep(script, luaPattern) instead`
	end
	return `{problem}. Only Studio may do that: run_luau with vm = "plugin" can`
end

return Host
