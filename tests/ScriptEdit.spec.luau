--!strict

-- tart.Edit over the real Edits, and a script editor that holds what a person has typed.

local loadPlugin = require("./loadPlugin")

local Spec: { [string]: () -> () } = {}

local function open(typed: string, options: { [string]: any }?): any
	local given: any = options or {}
	local studio: any = { typed = typed, writes = 0 }
	local shop: any = { ClassName = "Script", IsA = function(_: any, class: string): boolean return given.class == nil and class == "LuaSourceContainer" end, GetFullName = function(): string return "ServerScriptService.Shop" end }
	local services: any = {
		RunService = { IsRunning = function(): boolean return given.isRunning == true end },
		ScriptEditorService = { UpdateSourceAsync = function(_: any, target: any, change: (string) -> string?)
			assert(target == shop)
			if given.refuses then error("someone else has it", 0) end
			local edited = change(studio.typed)
			if edited then
				studio.typed = edited
				studio.writes += 1
			end
		end },
	}
	studio.shop = shop
	studio.Edit = loadPlugin("Lib/ScriptEdit", {
		modules = {
			Edits = loadPlugin("Exec/Edits"),
			Path = { ResolveScript = function(path: string): (any, string?)
				if path == "ServerScriptService.Shop" then return shop, nil end
				return nil, `no instance at "{path}"`
			end },
		},
		steps = {
			WillType = function() end,
			Edited = function(_: any, putBack: () -> boolean) studio.putBack = putBack end,
		},
		globals = {
			game = { GetService = function(_: any, name: string): any return services[name] end },
			typeof = function(value: any): string return if value == shop then "Instance" else typeof(value) end,
		},
	}).Edit
	return studio
end

local function same(actual: any, expected: any)
	assert(actual == expected, `expected {expected}\ngot {actual}`)
end

Spec["an edit stays, starts from what is typed in the editor, and answers with the changed lines as they end up"] = function()
	local studio = open("local a = 1\r\nlocal b = 2\r\nreturn a + b\r\n-- end")
	-- The first edit's line moves down when the second adds one above it.
	same(studio.Edit("ServerScriptService.Shop", { { "return a + b", "return a - b" }, { old = "local a = 1\n", new = "local a = 10\nlocal c = 3\n" } }),
		"ServerScriptService.Shop\n1: local a = 10\n2: local c = 3\n4: return a - b")
	same(studio.typed, "local a = 10\r\nlocal c = 3\r\nlocal b = 2\r\nreturn a - b\r\n-- end")
	same(studio.Edit(studio.shop, { "a - b", "a" }), "ServerScriptService.Shop\n4: return a")
	same(studio.Edit(studio.shop, { { "local c = 3\n", "" } }), "ServerScriptService.Shop\n2: local b = 2")
	assert(studio.putBack())
	same(studio.typed, "local a = 10\r\nlocal c = 3\r\nlocal b = 2\r\nreturn a\r\n-- end")
	assert(not studio.putBack(), "it wrote over text that changed since")
	studio.Edit(studio.shop, { { "local c = 3\n", "" } })
	local long = string.rep("x()\n", 40)
	same(studio.Edit(studio.shop, { { "-- end", `{long}-- end` } }),
		"ServerScriptService.Shop\n4: x()\n5: x()\n6: x()\n... 35 more lines\n42: x()\n43: x()\n44: -- end")
end

Spec["an edit that doesn't fit changes nothing and says why"] = function()
	local cases: { { any } } = {
		{ { { "a", "b" }, { "gone", "c" } }, 'ServerScriptService.Shop: edits[1]: old "gone" was not found. Nothing was changed.' },
		{ { { "x", "y" } }, "matches 2 places, so add surrounding text to make it unique. Nothing was changed." },
		{ { { "a" } }, "tart.Edit takes a script or its path" },
		{ "a", "tart.Edit takes a script or its path" },
	}
	for _, case in cases do
		local studio = open("a x x")
		local ok, problem = pcall(studio.Edit, studio.shop, case[1])
		assert(not ok and string.find(problem, case[2], 1, true), problem)
		same(studio.writes, 0)
	end
	for _, case in { { {}, "Shop.Old", 'no instance at "Shop.Old"' }, { { class = "Folder" }, "ServerScriptService.Shop", "not a script" }, { { refuses = true }, "ServerScriptService.Shop", "wasn't changed: someone else has it" }, { { isRunning = true }, "ServerScriptService.Shop", "give playtest `scripts" } } :: { { any } } do
		local ok, problem = pcall(open("a", case[1]).Edit, case[2], { { "a", "b" } })
		assert(not ok and string.find(problem, case[3], 1, true), problem)
	end
	-- What a FindFirstChild that found nothing hands on.
	local ok, problem = pcall(open("a").Edit, nil, { { "a", "b" } })
	assert(not ok and problem == "tart.Edit got nil for the script: there is no such instance", tostring(problem))
end

return Spec
