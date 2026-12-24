--!strict

local Serialize = require("../src/plugin/Exec/Serialize")
local loadPlugin = require("./loadPlugin")

local Spec = {}

local LIVE_MODULE = "ServerScriptService.Shop"

-- `copied` is the game module the snippet required; `result` what the snippet gave back.
local function runLuau(arguments: any, result: any, copied: string?): any
	local seen: any = {}
	local tool = loadPlugin("Tools/RunLuau", {
		modules = {
			Buffer = {
				written = 0,
				Since = function(): any
					return {}
				end,
			},
			Env = { Proxy = {} },
			Serialize = Serialize,
			GameVm = {
				Run = function(_: string, options: any): (boolean, string, any)
					seen.game = options
					return true, "rendered", { total = 3 }
				end,
			},
			Inject = {
				WatchedRequire = function(): (any, () -> string?)
					return require :: any, function(): string?
						return copied
					end
				end,
				Run = function(): (boolean, any)
					return true, result
				end,
			},
			Libs = {
				Sync = function() end,
				Preload = function() end,
			},
		},
	})
	seen.reply = tool.Run(arguments)
	return seen
end

Spec["json from the game VM is the value itself, not its text"] = function()
	local seen = runLuau({ code = "x", vm = "game", format = "json", waitUntil = "return true", timeoutSeconds = 3 })
	assert(seen.reply.structuredContent.value.total == 3)
	assert(seen.game.format == "json" and seen.game.waitUntil == "return true" and seen.game.timeoutSeconds == 3)
end

Spec["a successful json reply carries its value once"] = function()
	local reply = runLuau({ code = "x", format = "json" }, { a = 1 }).reply
	assert(reply.structuredContent.value.a == 1 and reply.structuredContent.ok)
	assert(reply.content == nil and reply.structuredContent.note == nil)
end

Spec["a fresh copy is named in both formats, and value keeps its shape"] = function()
	local text = runLuau({ code = "x" }, 1, LIVE_MODULE).reply.content[1].text
	assert(string.find(text, `{LIVE_MODULE} was a fresh copy`, 1, true), text)
	assert(string.find(text, 'vm="game"', 1, true), text)
	local json = runLuau({ code = "x", format = "json" }, 1, LIVE_MODULE).reply.structuredContent
	assert(json.value == 1 and string.find(json.note, LIVE_MODULE, 1, true))
	assert(not string.find(runLuau({ code = "x" }, 1).reply.content[1].text, "fresh copy", 1, true))
end

type FakeInstance = { [string]: any }

local function fakeInstance(name: string, ancestors: { any }): FakeInstance
	return {
		Name = name,
		IsDescendantOf = function(_: any, other: any): boolean
			return table.find(ancestors, other) ~= nil
		end,
		GetFullName = function(): string
			return name
		end,
	}
end

local function watchedRequire(isEdit: boolean, target: any): string?
	local game: any = {}
	function game.GetService(): any
		return {
			IsEdit = function(): boolean
				return isEdit
			end,
			FindFirstChild = function() end,
		}
	end
	if target.inGame then target = fakeInstance(target.name, { game }) end
	local inject = loadPlugin("Exec/Inject", {
		modules = { Runner = {}, [target.Name] = "module value" },
		globals = {
			game = game,
			Instance = {
				new = function(): any
					return {}
				end,
			},
			typeof = function(value: any): string
				return if value == target then "Instance" else type(value)
			end,
		},
	})
	target.name = target.Name
	local watched, copied = inject.WatchedRequire()
	assert(watched(target) == "module value")
	return copied()
end

Spec["only a game module in a running game counts as a fresh copy"] = function()
	assert(watchedRequire(false, { inGame = true, name = "Shop" }) == "Shop")
	assert(watchedRequire(true, { inGame = true, name = "Shop" }) == nil)
	assert(watchedRequire(false, { inGame = true, name = "__GIZMO_Equiv" }) == nil)
	assert(watchedRequire(false, fakeInstance("Loose", {})) == nil)
end

local function timelinePart(arguments: any): (any, { any })
	local synced: { any } = {}
	local tool = loadPlugin("Tools/TimelinePart", {
		globals = {
			game = {
				GetService = function(): any
					return {
						IsClient = function(): boolean
							return false
						end,
					}
				end,
			},
		},
		modules = {
			Bridge = {
				Connection = function(): any
					return { role = "server" }
				end,
			},
			Buffer = {
				written = 0,
				Since = function(): any
					return {}
				end,
			},
			Env = { Proxy = {} },
			Inject = {
				WatchedRequire = function(): (any, () -> string?)
					return nil, function(): string?
						return nil
					end
				end,
				Compile = function(): (any, string?)
					return nil, "no"
				end,
			},
			Libs = {
				Sync = function(libs: any)
					table.insert(synced, libs)
				end,
				Preload = function() end,
			},
			Runtime = {
				Context = function(): any
					return {}
				end,
			},
		},
	})
	return tool.Run(arguments), synced
end

Spec["timeline_part takes shipped libraries and says so even when an event fails"] = function()
	local libs = { Kit = { hash = "1", source = "return {}" } }
	local reply, synced = timelinePart({ events = { { code = "x" } }, _libs = libs })
	assert(synced[1] == libs and reply.isError and reply.structuredContent.libsSynced == true)
	assert(timelinePart({ events = { { code = "x" } } }).structuredContent == nil)
end

local function fakeRemote(className: string, path: string): any
	return {
		ClassName = className,
		connected = 0,
		IsA = function(_: any, class: string): boolean
			return class == className
		end,
		GetFullName = function(): string
			return path
		end,
	}
end

Spec["WatchAll watches events and names the functions it can't"] = function()
	local event = fakeRemote("RemoteEvent", "Remotes.Buy")
	event.OnClientEvent = {
		Connect = function(): any
			event.connected += 1
			return { Disconnect = function() end }
		end,
	}
	local callable = setmetatable(fakeRemote("RemoteFunction", "Remotes.GetPrice"), {
		__index = function(_: any, key: string)
			error(`{key} is a callback member; you can only set the callback value`)
		end,
	})
	local remotes = loadPlugin("Lib/Remotes", {
		modules = { Path = {}, Handover = { IsOurs = function() return false end }, Serialize = Serialize },
		globals = {
			game = {
				GetService = function(): any
					return {
						IsServer = function(): boolean
							return false
						end,
					}
				end,
			},
		},
	})
	local root = {
		GetDescendants = function(): { any }
			return { callable, event }
		end,
		DescendantAdded = {
			Connect = function(): any
				return { Disconnect = function() end }
			end,
		},
	}
	local count, note = remotes.WatchAll(root)
	assert(count == 1 and string.find(note, "Remotes.GetPrice", 1, true), note)
	remotes.WatchAll(root)
	assert(event.connected == 1, "a second WatchAll listened twice")
	remotes.Stop()
	assert(string.find(remotes.Report(), "Remotes.GetPrice", 1, true))
end

return Spec
