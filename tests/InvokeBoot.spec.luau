--!strict

-- Changing a playtest's scripts as it starts, from the launch arguments to the game's side reading what ran.

local luau = require("@lune/luau")

local Game = require("./invokeGame")
local loadPlugin = require("./loadPlugin")

local Spec = {}

local HANDLER = "r.OnServerInvoke = function() return 1 end"

type Side = { isEdit: boolean?, isServer: boolean?, arguments: any? }

local function place(scripts: { any }, side: Side?): any
	local given: Side = side or {}
	local world: any = { writes = 0 }
	for _, item in scripts do
		local source = item.Source
		item.GetFullName = function(): string
			return item.path
		end
		item.GetActor = function(): any
			return item.actor
		end
		item.Source = nil
		setmetatable(item, {
			__index = function(_: any, key: string): any
				if key == "Source" and source == nil then error("can't read") end
				return if key == "Source" then source else nil
			end,
			__newindex = function(_: any, key: string, value: any)
				assert(key == "Source")
				if item.refuses then error("String too long") end
				world.writes += 1
				source = value
			end,
		})
	end
	local host = {
		Scratch = function(): any
			return {}
		end,
		NewScript = function(_: string, source: string): any
			return { probe = source, Destroy = function() end }
		end,
	}
	local modules: any = {
		Host = host,
		InvokeRewrite = Game.rewrite,
		LuauLexer = Game.lexer,
		Query = { Find = function(): any
			return scripts
		end },
	}
	world.boot = loadPlugin("Playtest/Boot", {
		modules = modules,
		globals = {
			require = function(target: any): any
				if type(rawget(target, "probe")) == "string" then return luau.load(target.probe)() end
				return modules[target.name]
			end,
			game = { GetService = function(_: any, name: string): any
				if name == "RunService" then
					return {
						IsEdit = function(): boolean
							return given.isEdit == true
						end,
						IsServer = function(): boolean
							return given.isServer ~= false
						end,
					}
				end
				return { GetTestArgs = function(): any
					return given.arguments
				end }
			end },
		},
	})
	return world
end

Spec["only scripts that set a callback change, and what isn't covered is named"] = function()
	local shop: any = { path = "Shop", Source = HANDLER }
	local other: any = { path = "Other", Source = "return 1" }
	local world = place({
		shop,
		other,
		{ path = "Worker", Source = HANDLER, actor = {} },
		{ path = "Field", Source = "\nreturn { OnServerInvoke = print }" },
		{ path = "Hidden" },
		{ path = "Huge", Source = HANDLER, refuses = true },
	})
	local report = world.boot.Apply({ watchInvokes = true })
	assert(world.writes == 1 and other.Source == "return 1" and shop.Source ~= HANDLER)
	assert(#report.changed == 1 and report.handlers == 1 and report.changed[1].onServer)
	local missed = table.concat(report.notCovered, "\n")
	for _, expected in { "Worker: runs in an Actor", "Field:2: OnServerInvoke is a table field", "Hidden: its source", "Huge: left as it was" } do
		assert(string.find(missed, expected, 1, true), `{expected} isn't in: {missed}`)
	end
	assert(#report.notCovered == 4, missed)
end

Spec["a patch with no code is refused, not written"] = function()
	local shop: any = { path = "Shop", Source = "return 1" }
	local world = place({ shop })
	local report = world.boot.Apply({ patches = { { path = "Shop", before = "return 1", source = "-- nothing" } } })
	assert(shop.Source == "return 1" and #report.changed == 0 and #report.notCovered == 1)
end

Spec["a changed copy that doesn't compile is never installed"] = function()
	local names: { string } = {}
	for index = 1, 200 do
		names[index] = `local v{index} = r`
	end
	local full = `{table.concat(names, "\n")}\n{HANDLER}`
	luau.compile(full)
	local item: any = { path = "Full", Source = full }
	local world = place({ item })
	local report = world.boot.Apply({ watchInvokes = true })
	assert(world.writes == 0 and item.Source == full and #report.changed == 0)
	assert(string.find(report.notCovered[1], "Full: left as it was", 1, true), report.notCovered[1])
end

Spec["a patch lands only on the script it was made from, and is watched too"] = function()
	local shop: any = { path = "Shop", Source = "return 1" }
	local twin: any = { path = "Shop", Source = "return 2" }
	local world = place({ shop, twin })
	local report = world.boot.Apply({
		watchInvokes = true,
		patches = { { path = "Shop", before = "return 1", source = HANDLER }, { path = "Gone", before = "x", source = "y" } },
	})
	assert(twin.Source == "return 2" and string.find(shop.Source, "__GIZMO_tap(r)", 1, true) and report.handlers == 1)
	assert(#report.notCovered == 1 and string.find(report.notCovered[1], "^Gone: "))
end

Spec["the launch arguments start it, on the test's server only"] = function()
	local arguments = { gizmo = { boot = { watchInvokes = true } } }
	local function writes(side: Side): (number, any)
		local world = place({ { path = "Shop", Source = HANDLER } }, side)
		world.boot.Start()
		return world.writes, world.boot.Report()
	end
	assert(writes({ arguments = arguments }) == 1)
	assert(writes({ arguments = arguments, isServer = false }) == 0)
	assert(writes({}) == 0 and writes({ arguments = "someone else's" }) == 0)
	local count, report = writes({ arguments = arguments, isEdit = true })
	assert(count == 0 and string.find(report.notCovered[1], "edit place", 1, true))
end

Spec["a script that ran before it was changed is named, until its changed copy runs"] = function()
	local shop: any = { path = "Shop", Source = HANDLER }
	local world = place({ shop })
	world.boot.Apply({ watchInvokes = true })
	local vm = Game.vm()
	local invokes = vm.invokes({ Ask = function(target: string, method: string): any
		assert(target == "Boot" and method == "Report")
		return world.boot.Report()
	end })
	assert(string.find(invokes.Notes(), "haven't run yet: Shop", 1, true), invokes.Notes())
	vm.run(shop.Source, { r = Game.remote("Buy") })
	assert(invokes.Notes() == nil, invokes.Notes())
end

return Spec
