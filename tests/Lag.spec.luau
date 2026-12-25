--!strict

local expectContains = require("./expectContains")
local loadPlugin = require("./loadPlugin")

local task = require("@lune/task")

local Spec = {}

local FRAME = 1 / 60

-- `freezes` are { at, seconds } of play, `isFrozen` keeps every frame from ending, and one in `beatsPerDraw` is drawn.
local function fakeSide(options: { [string]: any }): any
	local isReading, startedAt = false, os.clock()
	local freezes: { any } = options.freezes or {}
	local onDraw: (() -> ())? = nil
	local beats = 0
	local Heartbeat = { Connect = function(_: any, handler: () -> ()): any
		local isConnected = not options.isFrozen
		task.spawn(function()
			while isConnected do
				task.wait(FRAME)
				if freezes[1] and os.clock() - startedAt > freezes[1][1] then task.wait(table.remove(freezes, 1)[2]) end
				while isReading do
					task.wait(FRAME)
				end
				if not isConnected then break end
				handler()
				beats += 1
				if onDraw and beats % (options.beatsPerDraw or 1) == 0 then onDraw() end
			end
		end)
		return { Disconnect = function() isConnected = false end }
	end }
	local services: { [string]: any } = {
		RunService = {
			Heartbeat = Heartbeat,
			IsClient = function(): boolean return true end,
			PreRender = { Connect = function(_: any, handler: () -> ()): any
				onDraw = handler
				return { Disconnect = function() onDraw = nil end }
			end },
		},
		Players = { LocalPlayer = { PlayerGui = options.playerGui } },
		Stats = setmetatable({ UI2DDrawcallCount = options.interfaceCalls or 0 }, { __index = function(): number return 0 end }),
	}
	local Lag = loadPlugin("Lib/Lag", {
		modules = {
			Blame = loadPlugin("Lib/Blame"),
			Verdict = loadPlugin("Lib/Verdict"),
			Samples = loadPlugin("Lib/Samples"),
			Failure = { Text = tostring },
			Drawing = { Count = function(): (number, number) return 0, 0 end },
			Memory = {
				Read = function(): any
					if options.memoryProblem then error(options.memoryProblem, 0) end
					isReading = true
					task.wait(options.readSeconds or 0)
					isReading = false
					return {}
				end,
				Steady = function(): { any } return {} end,
			},
			Sampler = { Start = function() if options.onStart then options.onStart() end end, Stop = function() end, Read = function(): any
				return { functions = options.functions or {}, luauMs = 0, windowMs = 4_000, pluginMs = 0, everyMs = 1 }
			end },
			Traffic = { Watch = function(): () -> any
				return function(): any return { heard = {}, changes = {}, jerky = {}, note = options.trafficNote } end
			end },
		},
		globals = {
			game = { QueryDescendants = function(): { any } return {} end, GetService = function(_: any, name: string): any return services[name] end },
			DateTime = { now = function(): any return { UnixTimestampMillis = os.clock() * 1000 } end },
		},
	})
	return Lag.Measure(4, options.startsAt)
end

Spec["an engine call is blamed on the script function that made it"] = function()
	local side = fakeSide({ functions = {
		{ name = "Raycast", ownMs = 900, totalMs = 900, drawnMs = 0, caller = "findTarget S.Brain:12" },
		{ name = "findTarget", script = "S.Brain", line = 12, ownMs = 100, totalMs = 1_000, drawnMs = 0 },
		{ name = "spin", script = "S.Coin", line = 3, ownMs = 500, totalMs = 500, drawnMs = 0 },
	} })
	local first, second = side.scripts[1], side.scripts[2]
	assert(#side.scripts == 2 and first.name == "findTarget S.Brain:12" and first.weight == 1_000, first.name)
	expectContains(first.amount, "ms, mostly Raycast")
	assert(second.name == "spin S.Coin:3" and not string.find(second.amount, "mostly", 1, true), second.amount)
end

local function isNear(value: number, wanted: number): boolean
	return math.abs(value - wanted) < wanted * 0.05
end

Spec["at 15 draws to 60 beats, what runs for a picture costs four times as much and the rest the same"] = function()
	local side = fakeSide({ beatsPerDraw = 4, functions = {
		{ name = "aim", script = "S.Camera", line = 1, ownMs = 100, totalMs = 100, drawnMs = 100 },
		{ name = "think", script = "S.Brain", line = 1, ownMs = 100, totalMs = 100, drawnMs = 0 },
	} })
	local aim, think = side.scripts[1], side.scripts[2]
	assert(aim.name == "aim S.Camera:1" and isNear(aim.weight, 400), `{aim.name} {aim.weight}`)
	assert(think.weight == 100, tostring(think.weight))
	assert(isNear(side.scriptMs, 500 / 240), tostring(side.scriptMs))
	assert(isNear(side.undrawn, 4) and isNear(side.draws, 15), `{side.undrawn} {side.draws}`)
end

Spec["a client seen to send, and never for a picture, doesn't send more when each frame is drawn"] = function()
	local function maySend(...: any): boolean
		return fakeSide({ functions = { ... } }).maySendDrawn
	end
	local function firing(drawnMs: number): any
		return { name = "RemoteEvent.FireServer", ownMs = 10, totalMs = 10, drawnMs = drawnMs, caller = "aim S.Camera:1" }
	end
	assert(maySend(firing(0)) == false and maySend(firing(0), firing(2)) and maySend())
end

Spec["it starts when the other side does"] = function()
	local startsAt = os.clock() + 1.5
	local sampledAt = 0
	local side = fakeSide({ startsAt = startsAt * 1000, onStart = function() sampledAt = os.clock() end })
	assert(math.abs(sampledAt - startsAt) < 0.05 and side.seconds == 4, `{sampledAt - startsAt}s off, over {side.seconds}s`)
end

Spec["the game's long frames are freezes, and the one that reading the memory holds up isn't"] = function()
	local freezes = fakeSide({ readSeconds = 0.7, freezes = { { 1.5, 0.3 }, { 4, 0.4 } } }).freezes
	assert(freezes.count == 2 and freezes.worstMs > 390 and freezes.worstMs < 450, `{freezes.count}, up to {freezes.worstMs} ms`)
end

Spec["a window in which no frame ended still gives numbers"] = function()
	local side = fakeSide({ isFrozen = true })
	for name, value in side do
		assert(value == value, `{name} is nan`)
	end
end

Spec["a menu that is hidden isn't blamed for the interface"] = function()
	local function made(parent: any, name: string, classes: string): any
		local children: { any } = {}
		local instance = { Name = name, Parent = parent, Visible = true, Enabled = true, children = children }
		function instance.IsA(_: any, class: string): boolean return string.find(classes, class, 1, true) ~= nil end
		function instance.GetChildren(): { any } return children end
		if parent.children then table.insert(parent.children, instance) end
		return instance
	end
	local playerGui = made({ Name = "Game" }, "PlayerGui", "")
	local layer = made(playerGui, "Hud", "ScreenGui LayerCollector")
	local closed = made(playerGui, "Lobby", "ScreenGui LayerCollector")
	local shop, bar = made(layer, "Shop", "GuiObject"), made(layer, "Bar", "GuiObject")
	closed.Enabled, shop.Visible = false, false
	for index = 1, 50 do
		made(shop, "Item", "GuiObject")
		made(closed, "Button", "GuiObject")
		if index <= 5 then made(bar, "Slot", "GuiObject") end
	end
	local interfaces = fakeSide({ interfaceCalls = 200, playerGui = playerGui }).interfaces
	assert(#interfaces == 1 and string.find(interfaces[1].name, "PlayerGui.Hud.Bar", 1, true), interfaces[1] and interfaces[1].name)
end

Spec["a memory reading that fails doesn't take away the other notes"] = function()
	local notes = table.concat(fakeSide({ memoryProblem = "not now", trafficNote = "took the events of Late" }).notes, "\n")
	expectContains(notes, "memory not read: not now")
	expectContains(notes, "took the events of Late")
end

return Spec
