--!strict

-- Stands in for Host.luau in the running game: asks the plugin for what only it may do.

local Wire = require(script.Parent.Wire)

local Host = {}

local plugin: BindableFunction? = nil
local home: Instance? = nil

function Host.Connect(bindable: BindableFunction, scratch: Instance)
	plugin = bindable
	home = scratch
end

-- `target` names the plugin module that has `method`.
function Host.Ask(target: string, method: string, ...: any): ...any
	return Wire.Ask(plugin :: BindableFunction, target, method, ...)
end

function Host.Scratch(): Instance?
	return home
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
