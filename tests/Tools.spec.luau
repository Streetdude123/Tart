--!strict

local Serialize = require("../src/plugin/Exec/Serialize")
local loadPlugin = require("./loadPlugin")

local Spec = {}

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
		modules = { Path = {}, Portable = {}, Serialize = Serialize },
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
