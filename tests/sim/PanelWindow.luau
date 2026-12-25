--!strict

-- An edit window as a person sees it: the plugin from its entry script on, with its panel, over a server the test plays.
-- The panel is made of Lune's own instances, which refuse a property or a value that Studio's class doesn't have.

local roblox: any = require("@lune/roblox")
local serde = require("@lune/serde")

local Attributes = require("./Attributes")
local DataModel = require("./DataModel")
local PluginLinks = require("./PluginLinks")

local PanelWindow = {}

local signals: { [string]: any } = {}
local function signalOf(instance: any, name: string): any
	local key: string = `{instance:GetDebugId()} {name}`
	signals[key] = signals[key] or PluginLinks.signal()
	return signals[key]
end

for class, names in { TextButton = { "Activated" }, TextBox = { "FocusLost" } } do
	for _, name in names do
		roblox.implementProperty(class, name, function(instance: any): any return signalOf(instance, name) end, function() end)
	end
end
roblox.implementMethod("Frame", "GetPropertyChangedSignal", function(instance: any, name: string): any
	-- Nothing lays out here, so the panel gets the size its window opens with once it asks for changes.
	if name == "AbsoluteSize" then instance.AbsoluteSize = roblox.Vector2.new(320, 360) end
	return signalOf(instance, name)
end)

roblox.implementMethod("TextBox", "IsFocused", function(): boolean return false end)
roblox.implementMethod("StyleSheet", "SetDerives", function() end)
for _, name in { "SetProperties", "SetPropertyTransition" } do
	roblox.implementMethod("StyleRule", name, function() end)
end

-- Lune's list of enums is older than some that the plugin names.
local Enum: any = setmetatable({}, { __index = function(_: any, name: string): any
	local known: boolean, enum: any = pcall(function(): any return roblox.Enum[name] end)
	return if known and enum then enum else setmetatable({}, { __index = function(_: any, item: string): string return item end })
end })

local function record(...: any): any
	return { ... }
end

export type Options = {
	-- What this machine's Studio has saved for the plugin.
	settings: { [string]: any },
	-- The modules in Tools/, by name.
	tools: { [string]: any }?,
	-- Plays the server: gets each message, and sends with `reply`.
	hears: (message: any, reply: (message: any) -> ()) -> (),
	-- False for a server that isn't there.
	isUp: (() -> boolean)?,
}

function PanelWindow.open(options: Options): any
	local window: any = { dialled = {}, warnings = {}, socket = nil }
	local unloading: any = PluginLinks.signal()

	local function openSocket(request: any): any
		table.insert(window.dialled, request.Url)
		local socket: any = { Opened = DataModel.Event(), MessageReceived = DataModel.Event(), Closed = DataModel.Event() }
		local isOpen: boolean = false
		local function reply(message: any)
			if isOpen then socket.MessageReceived.Fire(serde.encode("json", message)) end
		end
		function socket.Send(_: any, raw: string)
			assert(isOpen, "the socket isn't open")
			DataModel.task.defer(options.hears, serde.decode("json", raw), reply)
		end
		function socket.Close()
			if window.socket == socket then window.socket = nil end
			isOpen = false
			DataModel.task.defer(socket.Closed.Fire)
		end
		DataModel.task.defer(function()
			if options.isUp and not options.isUp() then return socket.Closed.Fire() end
			isOpen = true
			window.socket = socket
			socket.Opened.Fire()
		end)
		return socket
	end

	local widget: any = roblox.Instance.new("DockWidgetPluginGui")
	local overrides: { [string]: any } = {
		["Exec/Steps"] = { IsUndoNoise = function(): boolean return false end, Listen = function() end },
		["Playtest/Crashes"] = { Stop = function() end },
		["Playtest/Loans"] = { ReturnAll = function() end },
		["Playtest/Swap"] = { Recover = function(): any return {}, nil end },
	}
	for name, tool in options.tools or {} do
		overrides[`Tools/{name}`] = tool
	end
	local load = DataModel.new({
		root = ".",
		name = "Place1",
		placeId = 0,
		isServer = true,
		isClient = true,
		openSocket = openSocket,
		services = {
			LogService = { GetLogHistory = function(): any return {} end, MessageOut = PluginLinks.signal() },
			PluginConnectionService = PluginLinks.Edit(),
			TestService = Attributes({}),
			TweenService = { Create = function(_: any, instance: any, _info: any, goals: any): any
				return { Play = function()
					for name, value in goals do
						instance[name] = value
					end
				end }
			end },
		},
		overrides = overrides,
		warn = function(...: any) table.insert(window.warnings, tostring((...))) end,
		engine = {
			Color3 = roblox.Color3,
			DockWidgetPluginGuiInfo = { new = record },
			Enum = Enum,
			Font = roblox.Font,
			Instance = { new = function(class: string): any
				if class ~= "BindableEvent" then return roblox.Instance.new(class) end
				local event: any = PluginLinks.signal()
				return { Event = event, Fire = function(_: any, ...: any) event.fire(...) end, Destroy = function() end }
			end },
			NumberSequence = roblox.NumberSequence,
			NumberSequenceKeypoint = roblox.NumberSequenceKeypoint,
			TweenInfo = { new = record },
			UDim = roblox.UDim,
			UDim2 = roblox.UDim2,
			print = function() end,
			plugin = {
				Unloading = unloading,
				GetSetting = function(_: any, name: string): any return options.settings[name] end,
				SetSetting = function(_: any, name: string, value: any) options.settings[name] = value end,
				CreateToolbar = function(): any
					return { CreateButton = function(): any return { Click = PluginLinks.signal() } end }
				end,
				CreateDockWidgetPluginGuiAsync = function(): any return widget end,
			},
		},
	})

	function window.find(name: string): any
		return widget:FindFirstChild(name, true) or error(`the panel has no {name}`)
	end
	function window.says(name: string): string
		return window.find(name).Text
	end
	-- Presses a button as a person can: one that is off does nothing.
	function window.press(name: string)
		local button: any = window.find(name)
		if button.Interactable then signalOf(button, "Activated").fire() end
	end
	function window.type(name: string, text: string)
		local box: any = window.find(name)
		box.Text = text
		signalOf(box, "FocusLost").fire()
	end
	function window.hasPanel(): boolean
		return #widget:GetChildren() > 0
	end
	function window.unload()
		unloading.fire()
	end

	window.load = load
	load("init.server")
	return window
end

return PanelWindow
