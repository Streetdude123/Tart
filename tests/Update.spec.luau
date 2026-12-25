--!strict

local Roblox: any = require("@lune/roblox")

local loadPlugin = require("./loadPlugin")

local Spec = {}

local Instance = Roblox.Instance

-- A place whose ServerScriptService holds `Shop` with a script in it, and Playtest/Update for it.
local function window(): (any, any, any)
	local place: any = Instance.new("DataModel")
	local service: any = place:GetService("ServerScriptService")
	local folder: any = Instance.new("Folder")
	folder.Name, folder.Parent = "Shop", service
	local module: any = Instance.new("ModuleScript")
	module.Name, module.Source, module.Parent = "Prices", "return 1", folder
	local typed: { [any]: boolean } = {}
	local Update = loadPlugin("Playtest/Update", {
		modules = { Edits = loadPlugin("Exec/Edits"), Swap = { HasUnsavedEdits = function(instance: any): boolean return typed[instance] == true end } },
		globals = { game = place, Instance = Instance, Enum = { RunContext = { FromValue = function(_: any, value: number): any
			return if value == 2 then Roblox.Enum.RunContext.Client else Roblox.Enum.RunContext.Legacy
		end } } },
	})
	return Update, folder, typed
end

local function at(...: string): { { string } }
	local path: { { string } } = { { "ServerScriptService", "ServerScriptService" } }
	for _, step in { ... } do
		table.insert(path, string.split(step, ":"))
	end
	return path
end

Spec["what changed in the files is changed, made and taken away in the window"] = function()
	local Update, folder = window()
	local updated, kept = Update.Make({
		{ path = at("Shop:Folder", "Prices:ModuleScript"), from = { { source = "return 1" } }, to = { source = "return 2" } },
		{ path = at("Shop:Folder", "New:Folder"), from = {}, to = {} },
		{ path = at("Shop:Folder", "New:Folder", "Till:Script"), from = {}, to = { source = "print(1)", runContext = 2 } },
	})
	local made = folder:FindFirstChild("New"):FindFirstChild("Till")
	assert(updated == 3 and #kept == 0 and folder:FindFirstChild("Prices").Source == "return 2" and made.Source == "print(1)", table.concat(kept, ", "))
	assert(made.RunContext == Roblox.Enum.RunContext.Client)

	updated, kept = Update.Make({
		{ path = at("Shop:Folder", "New:Folder"), from = { {} } },
		{ path = at("Shop:Folder", "New:Folder", "Till:Script"), from = { { source = "print(1)", runContext = 2 } } },
	})
	assert(updated == 2 and #kept == 0 and folder:FindFirstChild("New") == nil, table.concat(kept, ", "))
end

Spec["what somebody made of a script in the window stays, and is named"] = function()
	local Update, folder, typed = window()
	local module = folder:FindFirstChild("Prices")
	local function change(to: any): any
		return { path = at("Shop:Folder", "Prices:ModuleScript"), from = { { source = "return 1" }, { source = "return 1.5" } }, to = to }
	end
	local function kept(changes: { any }, reason: string)
		local updated, names = Update.Make(changes)
		assert(updated == 0 and #names == 1 and string.find(names[1], reason, 1, true), names[1])
	end
	module.Source = "return 'mine'"
	kept({ change({ source = "return 2" }) }, "ServerScriptService.Shop.Prices (changed in the window)")
	kept({ change(nil) }, "changed in the window")
	module.Source = "return 1.5"
	typed[module] = true
	kept({ change({ source = "return 2" }) }, "edits in the script editor")
	typed[module] = nil
	kept({ { path = at("Shop:Folder"), from = { {} } } }, "holds something else")
	kept({ { path = at("Gone:Folder", "A:ModuleScript"), from = {}, to = { source = "" } } }, "what it belongs in")

	module.Source = "return 2\r\n"
	local updated, names = Update.Make({ change({ source = "return 2\n" }) })
	assert(updated == 0 and #names == 0, "it is there already")
	local twin: any = Instance.new("ModuleScript")
	twin.Name, twin.Parent = "Prices", folder
	kept({ change({ source = "return 3" }) }, "several of that name")
	twin.Parent, module.Parent = nil, nil
	kept({ change({ source = "return 3" }) }, "isn't in the window any more")
end

return Spec
