--!strict

local Roblox = require("@lune/roblox")
local loadPlugin = require("./loadPlugin")

local Instance = Roblox.Instance

local Spec = {}

local function textOf(reply: any): string
	return reply.content[1].text
end

local function expect(actual: string, expected: string)
	assert(actual == expected, `expected:\n{expected}\ngot:\n{actual}`)
end

local function make(className: string, name: string, parent: any?): any
	local instance: any = Instance.new(className)
	instance.Name = name
	instance.Parent = parent
	return instance
end

-- A place next to a service of Studio's own, whose contents no read should reach.
local function makePlace(): { game: any, services: { any }, shop: any }
	local place: any = Instance.new("DataModel")
	local scripts: any = place:GetService("ServerScriptService")
	local coreGui: any = place:GetService("CoreGui")
	make("Script", "StudioInternals", coreGui).Source = "local price = 1"
	local shop: any = make("Script", "Shop", scripts)
	return { game = place, services = { scripts }, shop = shop }
end

local function loadTool(name: string, place: any, modules: { [string]: any }?): any
	local stubs: { [string]: any } = modules or {}
	stubs.Bridge = stubs.Bridge or {}
	stubs.Path = {
		Resolve = function(path: string): any
			return place.game:FindFirstChild(path, true)
		end,
	}
	stubs.Query = {
		Services = function(): { any }
			return place.services
		end,
		Find = function(root: any, className: string): { any }
			local found: { any } = {}
			for _, scope: any in if root then { root } else place.services do
				for _, descendant: any in scope:GetDescendants() do
					if descendant:IsA(className) then table.insert(found, descendant) end
				end
			end
			return found
		end,
	}
	return loadPlugin(`Tools/{name}`, { modules = stubs, globals = { game = place.game } })
end

local function readLogs(entries: { any }, arguments: any?): string
	local tool = loadPlugin("Tools/GetLogs", {
		modules = {
			Buffer = {
				Since = function(): ({ any }, number)
					return entries, 0
				end,
			},
		},
	})
	return textOf(tool.Run(arguments or {}))
end

local function entry(time: number, severity: string, text: string): any
	return { time = time, severity = severity, text = text, cursor = 0 }
end

local NOON = 43_200 -- os.date follows this machine's zone, so times are matched and not spelled out

Spec["get_logs shows a time once per second and a level only when it isn't a print"] = function()
	local text: string = readLogs({ entry(NOON, "print", "loading"), entry(NOON, "warn", "slow"), entry(NOON + 1, "print", "ready") })
	assert(string.match(text, "^%d%d:%d%d:%d%d loading\n%[warn%] slow\n%d%d:%d%d:%d%d ready$"), text)
end

Spec["get_logs folds an error's stack into one line, and raw keeps it whole"] = function()
	local entries = {
		entry(NOON, "error", "ServerScriptService.Shop:12: boom"),
		entry(NOON, "info", "Stack Begin"),
		entry(NOON, "info", "Script 'ServerScriptService.Shop', Line 12 - function buy"),
		entry(NOON, "info", "Script 'ServerScriptService.Main', Line 4"),
		entry(NOON, "info", "Stack End"),
	}
	local text: string = readLogs(entries)
	assert(string.find(text, "\n  at ServerScriptService.Shop:12 buy < ServerScriptService.Main:4", 1, true), text)
	assert(not string.find(text, "Stack", 1, true), text)
	assert(string.find(readLogs(entries, { raw = true }), "[info] Stack Begin", 1, true))
end

Spec["get_tree lists the place's services, joins twins, and marks what depth cut off"] = function()
	local place = makePlace()
	local rig = make("Model", "Rig", place.shop)
	for _ = 1, 3 do
		make("Part", "Part", place.shop)
	end
	make("Part", "Head", rig)
	make("Part", "Torso", rig)
	place.game.Name = "Game"
	local text: string = textOf(loadTool("GetTree", place).Run({ depth = 2 }))
	expect(text, "Game (DataModel)\n  ServerScriptService\n    Shop (Script) +4")
	text = textOf(loadTool("GetTree", place).Run({ root = "Shop", depth = 1 }))
	expect(text, "Shop (Script)\n  Rig (Model) +2\n  Part x3")
end

Spec["get_tree still finds every instance of a class"] = function()
	local place = makePlace()
	make("Part", "Part", place.shop)
	make("Part", "Part", place.shop)
	expect(textOf(loadTool("GetTree", place).Run({ root = "Shop", className = "Part" })), "Shop (Script)\n  Part\n  Part")
end

Spec["search_scripts reads the place's own scripts and clips a minified line around the match"] = function()
	local place = makePlace()
	place.shop.Source = `\tlocal price = 5\nreturn \{{string.rep("x,", 400)}price,{string.rep("y,", 400)}}`
	local text: string = textOf(loadTool("SearchScripts", place).Run({ pattern = "price" }))
	local lines: { string } = string.split(text, "\n")
	assert(#lines == 3, text)
	expect(lines[1], place.shop:GetFullName())
	expect(lines[2], "1: local price = 5")
	assert(#lines[3] < 300 and string.find(lines[3], "x,price,y", 1, true), lines[3])
end

Spec["count_lines names its columns once"] = function()
	local script: any = {
		ClassName = "Script",
		Source = "-- why\nlocal a = 1\ngame.Changed:Connect(print)",
		GetFullName = function(): string
			return "ServerScriptService.Shop"
		end,
	}
	local service: any = {
		QueryDescendants = function(_: any, selector: string): { any }
			return if string.find(selector, ":not", 1, true) then { script } else {}
		end,
	}
	local text: string = textOf(loadTool("CountLines", { game = {}, services = { service } }).Run({}))
	expect(text, "1 script(s) under the place: 3 lines, 2 of them code\nlines code class path [hot]\n3 2 Script ServerScriptService.Shop [1 connect]")
end

Spec["optimization_ledger answers a write with that entry alone"] = function()
	local ledger = { ["A.Shop"] = { status = "applied", summary = "pooled", saved = 3 }, ["B.Main"] = { status = "skipped" } }
	local tool = loadTool("OptimizationLedger", makePlace(), {
		Bridge = {
			Request = function(): (boolean, any)
				return true, { entries = ledger }
			end,
		},
	})
	expect(textOf(tool.Run({ action = "write", script = "A.Shop", entry = {} })), "applied A.Shop -- pooled (saved=3)")
	expect(textOf(tool.Run({ action = "clear", script = "C.Gone" })), "cleared C.Gone")
	expect(textOf(tool.Run({ action = "read" })), "2 script(s) in the ledger:\napplied A.Shop -- pooled (saved=3)\nskipped B.Main")
end

return Spec
