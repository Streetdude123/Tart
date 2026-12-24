--!strict

-- Loads Bridge/init with its real transports, over stand-ins for the engine. `links` is a PluginConnectionService,
-- and without one it's a Studio from before that service.

local loadPlugin = require("./loadPlugin")
local Serialize = require("../src/plugin/Exec/Serialize")

export type Loaded = { bridge: any, transports: { [string]: any } }

return function(modules: { [string]: any }, globals: { [string]: any }, http: any, links: any?): Loaded
	local environment: { [string]: any } = table.clone(globals)
	environment.game = {
		PlaceId = 1,
		Name = "Place",
		GetService = function(_: any, name: string): any
			return if name == "PluginConnectionService" then links or error("no such service") else http
		end,
	}
	environment.Enum = {
		WebStreamClientType = {},
		PluginConnectionTargetType = { Edit = "Edit", Test = "Test" },
	}
	local function load(path: string, required: { [string]: any }): any
		return loadPlugin(path, { modules = required, globals = environment })
	end

	local Links = load("Bridge/Links", {})
	local transports: { [string]: any } = {}
	for _, name in { "WebSocket", "Http", "Link" } do
		transports[name] = load(`Bridge/Transport/{name}`, { script = {}, Links = Links })
	end
	local all: { [string]: any } = {
		Links = Links,
		Relay = load("Bridge/Relay", { Links = Links }),
		Serialize = Serialize,
		Transport = {},
		WebSocket = transports.WebSocket,
		Wire = loadPlugin("Bridge/Wire", { modules = { Serialize = Serialize } }),
	}
	for name, module in modules do
		all[name] = module
	end
	return { bridge = load("Bridge/init", all), transports = transports }
end
