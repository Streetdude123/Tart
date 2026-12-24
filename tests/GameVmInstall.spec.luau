--!strict

-- GameVm end to end against a stand-in DataModel: scripts run when parented, and like the real one,
-- the game's side only sees a payload that sits outside CoreGui.

local fs = require("@lune/fs")
local luau = require("@lune/luau")
local serde = require("@lune/serde")
local task = require("@lune/task")

local LibCache = require("../src/plugin/Exec/LibCache")
local loadPlugin = require("./loadPlugin")

local Spec = {}

local SOURCES: { [string]: string } = {
	Equiv = "Lib/Equiv", GameBridge = "Exec/GameBridge", LibCache = "Exec/LibCache",
	Query = "Lib/Query", Runner = "Exec/Runner", Serialize = "Exec/Serialize",
}

local function world(isServer: boolean): any
	local methods: any = {}
	local execute: (instance: any) -> any
	local required: { [any]: any } = {}

	local function new(className: string): any
		local fields: any = { ClassName = className, Name = className }
		local self = setmetatable({ children = {}, attributes = {}, fields = fields }, {
			__index = function(self: any, key: string): any
				if methods[key] then return methods[key] end
				return if fields[key] ~= nil then fields[key] else methods.FindFirstChild(self, key)
			end,
			__newindex = function(self: any, key: string, value: any)
				if key == "Parent" then
					if fields.Parent then table.remove(fields.Parent.children, table.find(fields.Parent.children, self)) end
					if value then table.insert(value.children, self) end
				end
				fields[key] = value
				if key == "Parent" and value and (className == "Script" or className == "LocalScript") then execute(self) end
			end,
		})
		return self
	end
	function methods.FindFirstChild(self: any, name: string): any
		for _, child in self.children do
			if child.fields.Name == name then return child end
		end
		return nil
	end
	function methods.GetChildren(self: any): any
		return table.clone(self.children)
	end
	function methods.IsA(self: any, class: string): boolean
		return self.fields.ClassName == class
	end
	function methods.Destroy(self: any)
		self.Parent = nil
	end
	function methods.SetAttribute(self: any, name: string, value: any)
		self.attributes[name] = value
	end
	function methods.GetAttribute(self: any, name: string): any
		return self.attributes[name]
	end
	function methods.Invoke(self: any, payload: any, request: any): any
		return self.fields.OnInvoke(payload.Parent.Name ~= "CoreGui" and payload or nil, request)
	end

	local container = new("Folder")
	container.Name = "PlayerScripts"
	local services: any = {
		HttpService = {
			JSONEncode = function(_: any, value: any): string
				return serde.encode("json", value)
			end,
			JSONDecode = function(_: any, text: string): any
				return serde.decode("json", text)
			end,
		},
		Players = { LocalPlayer = {
			FindFirstChild = function(): any
				return container
			end,
		} },
		RunService = {
			IsEdit = function(): boolean
				return false
			end,
			IsServer = function(): boolean
				return isServer
			end,
		},
		ServerScriptService = container,
		CoreGui = new("CoreGui"),
	}
	local game: any = {
		GetService = function(_: any, name: string): any
			return services[name] or error(`no service {name}`)
		end,
		FindFirstChild = function(_: any, name: string): any
			return if name == "PlayerScripts" then container else nil
		end,
	}

	function execute(instance: any): any
		local environment: any = {
			game = game,
			script = instance,
			task = task,
			Instance = { new = new },
			typeof = function(value: any): string
				return if type(value) == "table" and rawget(value, "fields") then "Instance" else typeof(value)
			end,
			require = function(module: any): any
				if required[module] == nil then required[module] = execute(module) end
				return required[module]
			end,
		}
		return luau.load(instance.Source, { debugName = instance.Name, environment = environment } :: any)()
	end

	local exec: any = {}
	local folders: any = {}
	folders.Parent = folders
	folders.Lib = {}
	for name, path in SOURCES do
		local source = { name = name, Source = fs.readFile(`src/plugin/{path}.luau`) }
		folders[name] = source
		folders.Lib[name] = source
	end
	for _, name in { "Inject", "Libs" } do
		folders[name] = { name = name }
	end

	exec.libs = {} :: any
	exec.container = container
	exec.new = new
	exec.gameVm = loadPlugin("Exec/GameVm", {
		globals = { game = game, Instance = { new = new }, script = { Parent = folders } },
		modules = {
			Inject = {
				Module = function(source: string, parent: any): any
					local module = new("ModuleScript")
					module.Source = source
					module.Parent = parent or services.CoreGui
					return module
				end,
			},
			Libs = {
				Sources = function(): any
					return exec.libs
				end,
				Mentioned = function(code: string): any
					local sources = {}
					for name, entry in exec.libs do
						sources[name] = entry.payload
					end
					return LibCache.Mentioned(code, sources)
				end,
			},
			Runner = loadPlugin("Exec/Runner"),
		},
	})
	return exec
end

for side, isServer in { server = true, client = false } do
	Spec[`a {side} snippet reaches the game, returns ok, text and data, and leaves nothing behind`] = function()
		local where = world(isServer)
		local ok, text, data = where.gameVm.Run("return { orders = 3 }")
		assert(ok and data.orders == 3, text)
		assert(string.find(text, "orders = 3", 1, true), text)
		local names = {}
		for _, child in where.container.children do
			table.insert(names, child.Name)
		end
		table.sort(names)
		assert(table.concat(names, " ") == "__GIZMO_Equiv __GIZMO_GameBridge __GIZMO_GameInvoke", table.concat(names, " "))
	end
end

Spec["libraries reach the game VM and update by hash"] = function()
	local where = world(true)
	where.libs.Kit = { hash = "1", payload = "return { version = 1 }" }
	assert(select(3, where.gameVm.Run("return gizmo.lib.Kit.version")) == 1)
	where.libs.Kit = { hash = "2", payload = "return { version = 2 }" }
	assert(select(3, where.gameVm.Run("return gizmo.lib.Kit.version")) == 2)
end

Spec["Require reads the live module, or one field of it"] = function()
	local where = world(true)
	local shop = where.new("ModuleScript")
	shop.Name = "Shop"
	shop.Source = "return { queue = { { total = 9 } }, night = 2 }"
	shop.Parent = where.container
	assert(where.gameVm.Run("require(game:FindFirstChild('PlayerScripts').Shop).night = 5"))
	assert(select(3, where.gameVm.Require("PlayerScripts.Shop", "night")) == 5)
	assert(select(3, where.gameVm.Require("PlayerScripts.Shop", "queue.1.total")) == 9)
	local ok, problem = where.gameVm.Require("PlayerScripts.Shop", "night.deep")
	assert(not ok and string.find(problem, "no deep in night.deep", 1, true), problem)
	assert(select(2, where.gameVm.Require("PlayerScripts.Gone")) == "nothing at PlayerScripts.Gone")
end

Spec["a hung game snippet gives the call back"] = function()
	local ok, problem = world(true).gameVm.Run("while true do task.wait() end", { timeoutSeconds = 0.05 })
	assert(not ok and string.find(problem, "still running", 1, true), problem)
end

return Spec
