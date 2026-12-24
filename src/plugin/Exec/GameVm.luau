--!strict

-- Runs code inside the running game's own script VM, rather than the plugin's.
--
-- The plugin can already create a ModuleScript and require it anywhere it's loaded (see
-- Inject.luau). What it can't do that way is share the require cache: `require(SomeModule)` from
-- the plugin builds a *fresh* copy of that module, so whatever state the running game accumulated
-- in it is invisible. That makes the plugin VM useless for the thing you most want during a
-- playtest -- looking at what a module actually holds right now.
--
-- The fix is a short-lived Script living in the game, exposing a BindableFunction. The plugin
-- hands it a ModuleScript and the `require` happens on the game's side of the fence, against the
-- game's cache. What runs over there is GameBridge.luau.
--
-- Everything here is created at runtime inside a playtest DataModel, so it disappears when the
-- playtest stops. Nothing touches the saved place.

local HttpService = game:GetService("HttpService")
local Players = game:GetService("Players")
local RunService = game:GetService("RunService")
local ServerScriptService = game:GetService("ServerScriptService")

local Inject = require(script.Parent.Inject)
local Libs = require(script.Parent.Libs)
local Runner = require(script.Parent.Runner)

local BRIDGE_NAME = "__GIZMO_GameBridge"
local INVOKE_NAME = "__GIZMO_GameInvoke"
local LIBS_FOLDER_NAME = "__GIZMO_Libs"
-- Also copied in: an equivalence checker that game-VM snippets can require to compare two live
-- functions. See Lib/Equiv.
local EQUIV_NAME = "__GIZMO_Equiv"
local READY_TIMEOUT = 5
-- The bridge enforces the snippet's own limit; this only catches a bridge that stopped answering.
local REPLY_GRACE = 2

local GameVm = {}

export type Options = {
	timeoutSeconds: number?,
	waitUntil: string?,
	-- text or json skips building the other; nil builds both.
	format: string?,
}

-- Copied in as children of the bridge script, under these names.
local PARTS: { [string]: LuaSourceContainer } = {
	GameBridge = script.Parent.GameBridge,
	LibCache = script.Parent.LibCache,
	Query = script.Parent.Parent.Lib.Query,
	Runner = script.Parent.Runner,
	Serialize = script.Parent.Serialize,
}

local BRIDGE_SOURCE = string.format(
	[[
local HttpService = game:GetService("HttpService")
local here = script.Parent
local invoke = require(script.GameBridge)({
	LibCache = require(script.LibCache),
	Query = require(script.Query),
	Runner = require(script.Runner),
	Serialize = require(script.Serialize),
	Load = function(module)
		return require(module)
	end,
	Encode = function(value)
		return HttpService:JSONEncode(value)
	end,
	Libs = function()
		local present = {}
		local folder = here:FindFirstChild("%s")
		for _, child in if folder then folder:GetChildren() else {} do
			present[child:GetAttribute("GizmoLibName")] = { hash = child:GetAttribute("GizmoHash"), module = child }
		end
		return present
	end,
})
local bindable = Instance.new("BindableFunction")
bindable.Name = "%s"
bindable.Archivable = false
bindable.OnInvoke = invoke
bindable.Parent = here
]],
	LIBS_FOLDER_NAME,
	INVOKE_NAME
)

-- Server code goes in ServerScriptService; client code goes in this player's PlayerScripts, which
-- is the only container on a client where a LocalScript created at runtime will actually run.
-- Snippets go here too: game scripts can't see CoreGui, where the plugin's own scratch folder is.
local function container(): (Instance?, string?)
	if RunService:IsServer() then
		return ServerScriptService, nil
	end
	local player = Players.LocalPlayer
	if not player then
		return nil, "no LocalPlayer, so this isn't a client DataModel"
	end
	local scripts = player:FindFirstChild("PlayerScripts")
	return scripts, if scripts then nil else "this client has no PlayerScripts yet"
end

local function copyModule(name: string, original: LuaSourceContainer, parent: Instance)
	local copy = Instance.new("ModuleScript")
	copy.Name = name
	copy.Source = (original :: ModuleScript).Source
	copy.Archivable = false
	copy.Parent = parent
end

local function install(parent: Instance)
	for _, name in { BRIDGE_NAME, INVOKE_NAME, EQUIV_NAME } do
		local previous = parent:FindFirstChild(name)
		if previous then
			previous:Destroy()
		end
	end
	copyModule(EQUIV_NAME, script.Parent.Parent.Lib.Equiv, parent)

	local bridge: any = Instance.new(if RunService:IsServer() then "Script" else "LocalScript")
	bridge.Name = BRIDGE_NAME
	bridge.Source = BRIDGE_SOURCE
	bridge.Archivable = false
	for name, original in PARTS do
		copyModule(name, original, bridge)
	end
	-- Last, because parenting is what starts the script.
	bridge.Parent = parent
end

-- Remembered rather than looked up, so a plugin update mid-playtest replaces the old bridge.
local installedIn: Instance? = nil

local function ensure(): (BindableFunction?, Instance?, string?)
	if RunService:IsEdit() then
		return nil, nil,
			"there's no game VM in edit mode -- this needs a playtest. Start one with the playtest "
				.. "tool, or use the plugin context, which runs in Studio itself."
	end

	local parent, problem = container()
	if not parent then
		return nil, nil, problem
	end

	if installedIn ~= parent or not parent:FindFirstChild(BRIDGE_NAME) then
		installedIn = parent
		local ok, failure = pcall(install :: any, parent)
		if not ok then
			installedIn = nil
			return nil, nil, `couldn't install the game bridge: {failure}`
		end
	end

	-- The bridge is an ordinary game script, so it starts on its own schedule, not ours.
	local deadline = os.clock() + READY_TIMEOUT
	repeat
		local bindable = parent:FindFirstChild(INVOKE_NAME)
		if bindable and bindable:IsA("BindableFunction") then
			return bindable, parent, nil
		end
		task.wait()
	until os.clock() >= deadline

	installedIn = nil
	return nil, nil, "the game bridge script never started -- is the playtest actually running?"
end

local libCounter = 0

local function syncGameLibs(parent: Instance)
	local sources = Libs.Sources()
	local folder = parent:FindFirstChild(LIBS_FOLDER_NAME)
	if not folder then
		if next(sources) == nil then return end
		local created = Instance.new("Folder")
		created.Name = LIBS_FOLDER_NAME
		created.Archivable = false
		created.Parent = parent
		folder = created
	end

	local current: { [string]: boolean } = {}
	for _, child in (folder :: Instance):GetChildren() do
		local name = child:GetAttribute("GizmoLibName") :: string
		local entry = sources[name]
		if entry and entry.hash == child:GetAttribute("GizmoHash") then
			current[name] = true
		else
			child:Destroy()
		end
	end

	for name, entry in sources do
		if current[name] then
			continue
		end
		libCounter += 1
		local mod = Instance.new("ModuleScript")
		mod.Name = `{name}_{libCounter}`
		mod.Source = `return function(gizmo) {entry.payload}\nend`
		mod.Archivable = false
		mod:SetAttribute("GizmoLibName", name)
		mod:SetAttribute("GizmoHash", entry.hash)
		mod.Parent = folder
	end
end

local function invokeBridge(source: string, options: Options, scratch: { Instance }): (boolean, any)
	local bindable, parent, problem = ensure()
	if not bindable then
		return false, problem
	end
	syncGameLibs(parent :: Instance)

	local function snippet(body: string): ModuleScript
		local module, refusal = Inject.Module(`return function(gizmo) {body}\nend`, parent)
		if not module then error(refusal, 0) end
		table.insert(scratch, module)
		return module
	end

	local limit = options.timeoutSeconds
	local request = {
		timeout = limit,
		waitUntil = if options.waitUntil then snippet(options.waitUntil) else nil,
		format = options.format,
		libs = Libs.Mentioned(`{source}\n{options.waitUntil or ""}`),
	}
	local module = snippet(source)
	return Runner.Run(function(): any
		return (bindable :: BindableFunction):Invoke(module, request)
	end, { timeout = if limit then limit + REPLY_GRACE else nil })
end

-- Returns ok, the rendered result, and the same result as plain data (tables, strings, numbers and
-- booleans). The snippet runs as a function body, so `return` works. No timeout means no limit.
function GameVm.Run(source: string, options: Options?): (boolean, string, any)
	local scratch: { Instance } = {}
	local called, ok, reply = pcall(invokeBridge, source, options or {}, scratch)
	for _, module in scratch do
		module:Destroy()
	end

	if not called then
		return false, `the game bridge refused the call: {ok}`, nil
	end
	if not ok then
		return false, tostring(reply), nil
	end
	if type(reply) ~= "table" then
		return false, "the game bridge answered with something unreadable", nil
	end
	local data = if reply.data then HttpService:JSONDecode(reply.data).value else nil
	return reply.ok == true, reply.text or "", data
end

-- Reads the module the *game* holds, with whatever state it has built up by now. `path` is a dotted
-- DataModel path; `field` a dotted path inside the module's table, so one value costs one value.
function GameVm.Require(path: string, field: string?): (boolean, string, any)
	if type(path) ~= "string" or path == "" then
		return false, 'Require takes a dotted path, like "ReplicatedStorage.Modules.Combat"', nil
	end

	-- Resolved on the game's side rather than here, so a path pointing at something only the
	-- server can see still works.
	return GameVm.Run(table.concat({
		`local path, field = {string.format("%q", path)}, {string.format("%q", field or "")}`,
		"local current = game",
		'for segment in string.gmatch(path, "[^%.]+") do',
		"	local found = current:FindFirstChild(segment)",
		"	if not found and current == game then",
		"		found = (pcall(game.GetService, game, segment)) and game:GetService(segment) or nil",
		"	end",
		'	if not found then error("nothing at " .. path, 0) end',
		"	current = found",
		"end",
		"local value = require(current)",
		'for key in string.gmatch(field, "[^%.]+") do',
		'	if type(value) ~= "table" then error(`no {key} in {field}: its parent is a {typeof(value)}`, 0) end',
		"	local item = value[key]",
		"	if item == nil then item = value[tonumber(key)] end",
		"	value = item",
		"end",
		"return value",
	}, "\n"))
end

return GameVm
