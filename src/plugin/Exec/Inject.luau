--!strict
--!optimize 2

-- Compiles and runs a chunk of Luau in whichever VM this module was required from.
--
-- `loadstring` isn't involved and doesn't need to be: a plugin can write a ModuleScript's Source in
-- whatever DataModel it's loaded into, and require does the rest. That works in the edit DataModel
-- and in a playtest alike, with LoadStringEnabled off.
--
-- Fresh every call is the whole trick: `require` caches by instance, so reusing one would hand
-- back the first run's result forever no matter what the source says now.

local Host = require(script.Parent.Host)
local Runner = require(script.Parent.Runner)

local DEFAULT_TIMEOUT = 10

local Inject = {}

local counter = 0

local INJECTION_DENIED = "Studio won't let Gizmo create scripts, so run_luau can't work. Open the "
	.. "Plugins ribbon, click Plugin Management, and allow script injection for Gizmo."

-- Compiles without running past the top level, and hands back the callable. Separating this from
-- running is what lets a timeline check its whole payload before the playtest starts, and compile
-- each event once instead of once per firing.
--
-- Wrapping in a function is what lets a snippet with no `return` work at all -- a ModuleScript
-- body that returns nothing is a hard require error. The wrapper stays on line 1 so a syntax
-- error still reports the snippet's own line numbers.
function Inject.Compile(source: string, parameters: string?): (((...any) -> ...any)?, string?)
	counter += 1
	local made: boolean, created: any = pcall(
		Host.NewScript,
		"ModuleScript",
		`return function({parameters or "gizmo"}) {source}\nend`
	)
	if not made then
		return nil, `{INJECTION_DENIED} ({created})`
	end

	local module: ModuleScript = created
	module.Name = `chunk{counter}`
	module.Parent = Host.Scratch()
	local ok, chunk = pcall(require :: any, module)
	pcall(function()
		module:Destroy()
	end)
	if not ok then
		return nil, tostring(chunk)
	end
	return chunk :: any, nil
end

-- Returns ok plus either the snippet's return value or the failure text. `env` is handed to the
-- snippet as its `gizmo` argument.
function Inject.Run(source: string, env: { [string]: any }?, timeout: number?, waitUntil: string?): (boolean, any)
	local chunk, refusal = Inject.Compile(source)
	if not chunk then
		return false, refusal
	end

	local predicate: ((...any) -> ...any)? = nil
	if waitUntil then
		local condition: ((...any) -> ...any)?, problem: string? = Inject.Compile(waitUntil)
		if not condition then return false, `waitUntil: {problem}` end
		predicate = condition
	end

	return Runner.Run(chunk, { timeout = timeout or DEFAULT_TIMEOUT, waitUntil = predicate }, env or {})
end

return Inject
