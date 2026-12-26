--!strict

local Roblox: any = require("@lune/roblox")
local serde = require("@lune/serde")
local Serialize = require("../src/plugin/Exec/Serialize")
local loadPlugin = require("./loadPlugin")

local Lint = loadPlugin("Lib/Lint", { modules = { LuauScan = loadPlugin("Lib/LuauScan", { modules = { LuauLexer = loadPlugin("Lib/LuauLexer") } }) } })

local Instance = Roblox.Instance

-- Lune has no selectors; the one the tools use names a class, which Studio matches the way IsA does.
Roblox.implementMethod("Instance", "QueryDescendants", function(self: any, selector: string): { any }
	local found: { any } = {}
	for _, descendant in self:GetDescendants() do
		if descendant:IsA(selector) then table.insert(found, descendant) end
	end
	return found
end)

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
local function makePlace(): { game: any, shop: any }
	local place: any = Instance.new("DataModel")
	local scripts: any = place:GetService("ServerScriptService")
	local coreGui: any = place:GetService("CoreGui")
	make("Script", "StudioInternals", coreGui).Source = "local price = 1"
	local shop: any = make("Script", "Shop", scripts)
	return { game = place, shop = shop }
end

local function loadTool(name: string, place: any, modules: { [string]: any }?): any
	local stubs: { [string]: any } = modules or {}
	stubs.Bridge = stubs.Bridge or {}
	stubs.Path = {
		Names = function(instance: any): any return string.split(instance:GetFullName(), ".") end,
		Resolve = function(path: string): any
			return place.game:FindFirstChild(path, true)
		end,
	}
	stubs.Serialize = Serialize
	stubs.Query = loadPlugin("Lib/Query", { globals = { game = place.game, typeof = Roblox.typeof or typeof } })
	return loadPlugin(`Tools/{name}`, { modules = stubs, globals = { game = place.game } })
end

local Fold = loadPlugin("Log/Fold", { modules = { Buffer = {} } })

local function readLogs(entries: { any }, arguments: any?): string
	local tool = loadPlugin("Tools/GetLogs", {
		modules = {
			Fold = Fold,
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

Spec["get_logs says how many older lines Studio logged that are gone"] = function()
	local history: { any } = {}
	for index = 1, 512 do
		history[index] = { message = `line {index}`, messageType = 1, timestamp = NOON }
	end
	local Buffer = loadPlugin("Log/Buffer", { globals = {
		Enum = { MessageType = { MessageOutput = 1, MessageInfo = 2, MessageWarning = 3, MessageError = 4 } },
		game = { GetService = function(): any
			return { GetLogHistory = function(): any return history end, MessageOut = { Connect = function() end } }
		end },
	} })
	Buffer.Start()
	local tool = loadPlugin("Tools/GetLogs", { modules = { Buffer = Buffer, Fold = Fold } })
	local text: string = textOf(tool.Run({ count = 1, raw = true }))
	assert(string.find(text, "^%-%- the last 1 of 500 lines, 12 older no longer held\n.*line 512$"), text)
	text = textOf(tool.Run({ match = "^line 12$" }))
	assert(text == "no log lines matched; 12 older lines are no longer held", text)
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

Spec["get_logs shows an error's variables once, under its stack"] = function()
	local function boom(time: number): any return entry(time, "error", "Shop:12: boom") end
	local first, second = boom(NOON), boom(NOON + 1)
	second.locals = "locals: hp = 7"
	local text: string = readLogs({ first, entry(NOON, "info", "Stack Begin"), entry(NOON, "info", "Script 'Shop', Line 12"), entry(NOON, "info", "Stack End"), second, boom(NOON + 2) })
	assert(string.find(text, "boom\n%d%d:%d%d:%d%d #2$") == nil and select(2, string.gsub(text, "locals", "")) == 1, text)
	assert(string.find(text, "boom\n  locals: hp = 7\n", 1, true), text)
	assert(string.find(readLogs({ second }, { raw = true }), "boom\n  locals: hp = 7", 1, true))
	assert(string.find(readLogs({ entry(NOON, "print", "  locals: fake") }), "[print]", 1, true))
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
	expect(text, "Game (DataModel)\n  ServerScriptService\n    Shop (Script) +6")
	text = textOf(loadTool("GetTree", place).Run({ root = "Shop", depth = 1 }))
	expect(text, "Shop (Script)\n  Rig (Model) +2\n  Part x3")
end

Spec["get_tree counts a folder of plain parts once, not part by part"] = function()
	local counts: number = 0
	local function fake(name: string, className: string, children: { any }): any
		return {
			Name = name,
			ClassName = className,
			GetChildren = function(): { any } return children end,
			GetDescendants = function(): { any }
				counts += 1
				return children
			end,
		}
	end
	local parts: { any } = {}
	for index = 1, 500 do
		parts[index] = fake(`Tile{index}`, "Part", {})
	end
	local floor = fake("Floor", "Folder", parts)
	local place = { game = { FindFirstChild = function(): any return floor end } }
	expect(
		textOf(loadTool("GetTree", place).Run({ root = "Floor" })),
		"Floor (Folder)\n  500 x Part: Tile1, Tile2, Tile3, Tile4, Tile5, +495 more names"
	)
	assert(counts == 1, `counted {counts} times`)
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

Spec["count_lines counts a per-frame connection once, and lines as tart.Rows does"] = function()
	local place = makePlace()
	place.shop.Source = "local Run = game:GetService('RunService')\nRun.RenderStepped:Connect(print)\n"
	local text: string = textOf(loadTool("CountLines", place).Run({}))
	assert(string.find(text, `2 2 Script {place.shop:GetFullName()} [1 per-frame, 1 connect]`, 1, true), text)
end

Spec["count_lines names its columns once"] = function()
	local place = makePlace()
	place.shop.Source = "-- why\nlocal a = 1\ngame.Changed:Connect(print)"
	local text: string = textOf(loadTool("CountLines", place).Run({}))
	expect(text, `1 script(s) under the place: 3 lines, 2 of them code\nlines code class path [hot]\n3 2 Script {place.shop:GetFullName()} [1 connect]`)
end

-- A script in every kind of place: a service nobody knows, one Studio owns, and one tagged to be left out.
local function makeWidePlace(): any
	local place = makePlace()
	place.shop.Source = "while true do end -- needle"
	for _, service in { "TestService", "Chat", "PathfindingService" } do
		make("Script", `In{service}`, place.game:GetService(service)).Source = "while true do end -- needle"
	end
	local storage: any = place.game:GetService("ServerStorage")
	make("Script", "Vendored", storage).Source = "while true do end -- needle"
	storage:AddTag("excludeLOC")
	return place
end

Spec["every tool means the same thing by the whole place"] = function()
	local place = makeWidePlace()
	local drifted: { string } = {}
	local bridge = {
		Request = function(_: string, params: any): (boolean, any)
			for _, script in params.scripts do
				table.insert(drifted, table.concat(script.path, "."))
			end
			return true, { drift = {} }
		end,
	}
	local replies: { [string]: string } = {
		search = textOf(loadTool("SearchScripts", place).Run({ pattern = "needle" })),
		tree = textOf(loadTool("GetTree", place).Run({ className = "Script" })),
		count = textOf(loadTool("CountLines", place).Run({})),
		lint = textOf(loadTool("LintHotpaths", place, { Lint = Lint }).Run({ minSeverity = "low" })),
	}
	loadTool("SearchScripts", place, { Bridge = bridge }).Run({ drift = true })
	replies.drift = table.concat(drifted, "\n")
	for name, reply in replies do
		for _, script in { "Shop", "InTestService", "InChat" } do
			assert(string.find(reply, script, 1, true), `{name} missed {script}:\n{reply}`)
		end
		assert(not string.find(reply, "StudioInternals", 1, true), `{name} read Studio's own:\n{reply}`)
		local leavesOutTagged: boolean = name == "count" or name == "lint"
		assert((string.find(reply, "Vendored", 1, true) == nil) == leavesOutTagged, `{name}:\n{reply}`)
		assert(not leavesOutTagged or string.find(reply, "1 script(s) tagged excludeLOC left out", 1, true), reply)
	end
end

Spec["get_tree names a service that holds something and isn't known to be the place's"] = function()
	local text: string = textOf(loadTool("GetTree", makeWidePlace()).Run({ depth = 1 }))
	assert(string.find(text, "-- not read as part of the place: PathfindingService +1", 1, true), text)
	assert(not string.find(text, "CoreGui", 1, true), text)
end

Spec["a script or folder asked for by name is read whatever its own tag"] = function()
	local place = makeWidePlace()
	assert(string.find(textOf(loadTool("CountLines", place).Run({ root = "ServerStorage" })), "Vendored", 1, true))
	assert(string.find(textOf(loadTool("CountLines", place).Run({ root = "Vendored" })), "1 script(s) under", 1, true))
end

Spec["export_rbxm takes any service of the place and none of Studio's"] = function()
	local place = makeWidePlace()
	local services: any = {
		SerializationService = { SerializeInstancesAsync = function(): buffer return buffer.create(4) end },
		EncodingService = { Base64Encode = function(_: any, data: buffer): buffer return data end },
	}
	local game: any = {
		GetService = function(_: any, name: string): any return services[name] end,
		GetChildren = function(): any return place.game:GetChildren() end,
	}
	local tool = loadTool("ExportRbxm", { game = game })
	assert(not tool.Run({ name = "a", service = "TestService" }).isError)
	assert(tool.Run({ name = "a", service = "CoreGui" }).isError)
	assert(tool.Run({ name = "a", service = "Wrokspace" }).isError)
end

Spec["optimization_ledger answers a write with that entry alone, and a clear with whether it was there"] = function()
	local ledger = {
		["A.Shop"] = { status = "applied", summary = "pooled", saved = 3, frames = { before = 9 } },
		["B.Main"] = { status = "skipped" },
	}
	local existed: boolean = true
	local tool = loadPlugin("Tools/OptimizationLedger", {
		modules = {
			Bridge = {
				Request = function(): (boolean, any)
					return true, { entries = ledger, existed = existed }
				end,
			},
		},
		globals = {
			game = {
				GetService = function(): any
					return { JSONEncode = function(_: any, value: any): string return serde.encode("json", value) end }
				end,
			},
		},
	})
	local shop: string = 'applied A.Shop -- pooled (frames={"before":9}, saved=3)'
	expect(textOf(tool.Run({ action = "write", script = "A.Shop", entry = {} })), shop)
	expect(textOf(tool.Run({ action = "clear", script = "C.Gone" })), "cleared C.Gone")
	existed = false
	expect(textOf(tool.Run({ action = "clear", script = "C.Gnoe" })), "the ledger has no C.Gnoe")
	expect(textOf(tool.Run({ action = "read" })), `2 script(s) in the ledger, updatedAt left out:\n{shop}\nskipped B.Main`)
end

Spec["get_logs keeps the lines that match, and says what is wrong with a pattern that can't"] = function()
	local entries = { entry(NOON, "print", "coins 5"), entry(NOON, "print", "loading"), entry(NOON, "print", "coins 9") }
	local text: string = readLogs(entries, { match = "coins %d" })
	assert(string.match(text, "coins 5\ncoins 9$") and not string.find(text, "loading", 1, true), text)
	assert(readLogs(entries, { match = "gems" }) == "no log lines matched")
	local reply = loadPlugin("Tools/GetLogs", { modules = { Fold = Fold, Buffer = { Since = function(): ({ any }, number)
		return entries, 0
	end } } }).Run({ match = "%" })
	assert(reply.isError and string.find(textOf(reply), "isn't a valid pattern", 1, true), textOf(reply))
end

Spec["a scan of a big place stops when its call is cancelled"] = function()
	local Deadline, Scope = loadPlugin("Exec/Deadline"), loadPlugin("Exec/Scope")
	local place = makePlace()
	local deadline = Deadline.In(nil)
	Deadline.Cancel(deadline)
	local bridge = { Request = function(): (boolean, any)
		return true, {}
	end }
	for name, arguments in { SearchScripts = { pattern = "x" }, CountLines = {}, LintHotpaths = {}, ["SearchScripts "] = { drift = true } } :: any do
		local scope = Scope.Root(deadline, 0)
		-- As if it had been working since the start.
		scope.breathedAt = 0
		Scope.Adopt(scope)
		local ok, problem = pcall(loadTool((string.gsub(name, " ", "")), place, { Lint = Lint, Bridge = bridge }).Run, arguments)
		assert(not ok and string.find(problem, "stopped when the call was cancelled", 1, true), `{name}: {problem}`)
	end
end

return Spec
