--!strict

-- An instance as far as its attributes go.

local PluginLinks = require("./PluginLinks")

return function(values: { [string]: any }): any
	local changed: { [string]: any } = {}
	local function signalOf(name: string): any
		changed[name] = changed[name] or PluginLinks.signal()
		return changed[name]
	end
	return {
		GetAttribute = function(_: any, name: string): any return values[name] end,
		SetAttribute = function(_: any, name: string, value: any)
			values[name] = value
			signalOf(name).fire()
		end,
		GetAttributeChangedSignal = function(_: any, name: string): any return signalOf(name) end,
	}
end
