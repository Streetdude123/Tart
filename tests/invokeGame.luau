--!strict

-- Runs rewritten scripts against stand-in remotes. A callback can be set and never read, as measured in
-- Studio 0.751, and the call site gets what the handler returns or raises.

local luau = require("@lune/luau")
local task = require("@lune/task")

local loadPlugin = require("./loadPlugin")

local lexer = loadPlugin("Lib/LuauLexer")
local tap = loadPlugin("Playtest/InvokeTap")
local sites = loadPlugin("Playtest/InvokeSites", { modules = { LuauLexer = lexer } })
local rewrite = loadPlugin("Playtest/InvokeRewrite", { modules = { InvokeSites = sites, InvokeTap = tap } })

local Game = {}

Game.lexer = lexer
Game.rewrite = rewrite
Game.sites = sites

function Game.remote(name: string, className: string?): any
	local callbacks: any = {}
	local class = className or "RemoteFunction"
	local self: any = { isInstance = true, callbacks = callbacks }
	return setmetatable(self, {
		__index = function(_: any, key: string): any
			if key == "IsA" then return function(_: any, wanted: string): boolean
				return wanted == class
			end end
			if key == "GetFullName" then return function(): string
				return name
			end end
			if key == "Name" then return name end
			error(`{key} is a callback member of RemoteFunction; you can only set the callback value, get is not available`)
		end,
		__newindex = function(_: any, key: string, value: any)
			if class ~= "RemoteFunction" or key == "OnClientInvoke" and rawget(self, "isServer") then error(`{key} can't be set on {name}`) end
			callbacks[key] = value
		end,
	})
end

-- One VM: scripts run in it share `_G`.
function Game.vm(shared: any?): any
	local vms: any = shared or {}
	local vm: any = { G = {}, vms = vms }
	vm.environment = {
		_G = vm.G,
		task = task,
		SharedTable = { update = function(target: any, key: string, change: any)
			target[key] = change(target[key])
		end },
		game = { GetService = function(_: any, service: string): any
			if service == "RunService" then return { IsServer = function(): boolean
				return true
			end } end
			return { GetSharedTable = function(): any
				return vms
			end }
		end },
		typeof = function(value: any): string
			return if type(value) == "table" and rawget(value, "isInstance") then "Instance" else typeof(value)
		end,
	}
	function vm.run(source: string, globals: { [string]: any }?): ...any
		local environment = table.clone(vm.environment)
		for name, value in globals or {} do
			environment[name] = value
		end
		return luau.load(source, { debugName = "Shop", environment = environment } :: any)()
	end
	function vm.invokes(host: any?): any
		return loadPlugin("Lib/Invokes", { modules = { Host = host or {} }, globals = vm.environment })
	end
	return vm
end

return Game
