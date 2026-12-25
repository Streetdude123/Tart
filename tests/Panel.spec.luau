--!strict

-- What a person sees and can press in the edit window's panel, with the plugin's own code from its entry script on.

local task = require("@lune/task")
local PanelWindow = require("./sim/PanelWindow")

local Spec: { [string]: () -> () } = {}

local A_WHILE = 0.5
-- Longer than the plugin ever waits before it dials again.
local LONG = 5
local TOOL = { Definition = { name = "look", description = "Looks.", inputSchema = {} }, Run = function() end }

local function welcome(message: any, reply: (message: any) -> ())
	if message.method == "session/hello" then reply({ id = message.id, result = { ok = true, maxMessageBytes = 1e6 } }) end
end

local function expect(window: any, word: string, canConnect: boolean, canDisconnect: boolean)
	local got = `{window.says("StatusWord")}, connect {window.find("Connect").Interactable}, disconnect {window.find("Disconnect").Interactable}`
	local wanted = `{word}, connect {canConnect}, disconnect {canDisconnect}`
	assert(got == wanted, `expected "{wanted}", got "{got}"`)
end

Spec["the panel connects with the port and token typed into it, and Disconnect ends that for good"] = function()
	local settings: { [string]: any } = {}
	local token: string? = nil
	local window = PanelWindow.open({ settings = settings, hears = function(message, reply)
		if message.method == "session/hello" then token = message.params.token end
		welcome(message, reply)
	end })
	window.press("Connect")
	assert(window.says("StatusWord") == "no token" and #window.dialled == 0)
	assert(window.find("TokenGroup").Size.Y.Offset > 0 and window.says("ToggleWord") == "Hide", "the box to paste it in stays shut")
	window.type("TokenInput", "secret")
	window.type("PortInput", "9000")
	window.press("Connect")
	task.wait(A_WHILE)
	assert(window.dialled[1] == "ws://127.0.0.1:9000" and token == "secret", tostring(window.dialled[1]))
	assert(settings.port == "9000" and settings.token == "secret", "the next Studio won't know them")
	expect(window, "connected", false, true)

	window.press("Disconnect")
	task.wait(LONG)
	expect(window, "not connected", true, false)
	assert(window.socket == nil and #window.dialled == 1, "it is still connected, or came back")
	window.press("Connect")
	task.wait(A_WHILE)
	expect(window, "connected", false, true)
	window.unload()
	assert(window.socket == nil, "a plugin that is gone keeps its connection")
	assert(not window.hasPanel(), "a reloaded plugin would stack its panel on this one")
end

Spec["a place that was never saved has one id on this machine, whichever window asks"] = function()
	local settings: { [string]: any } = { token = "secret" }
	local ids: { string } = {}
	local function hears(message: any)
		if message.method == "session/hello" then table.insert(ids, message.params.placeId) end
	end
	for _ = 1, 2 do
		PanelWindow.open({ settings = settings, hears = hears })
		task.wait(A_WHILE)
	end
	assert(#ids == 2 and #ids[1] > 10 and ids[1] == ids[2], table.concat(ids, " and "))
end

Spec["a tool the server would refuse is named in a warning, and the others still register"] = function()
	local function with(changes: { [string]: any }): any
		local definition: { [string]: any } = table.clone(TOOL.Definition)
		for key, value in changes do
			definition[key] = value
		end
		return { Definition = definition, Run = TOOL.Run }
	end
	local listed: { any } = {}
	local window = PanelWindow.open({
		settings = { token = "secret" },
		tools = {
			Good = TOOL,
			Name = with({ name = "two words" }),
			Silent = with({ name = "silent", description = "" }),
			Schema = with({ name = "schema", inputSchema = { type = "array" } }),
			Timeout = with({ name = "timeout", timeoutMs = 0 }),
			Bare = { Run = TOOL.Run },
		},
		hears = function(message, reply)
			if message.method == "session/hello" then listed = message.params.tools end
			welcome(message, reply)
		end,
	})
	task.wait(A_WHILE)
	assert(#listed == 1 and listed[1].name == "look", `{#listed} tools`)
	table.sort(window.warnings)
	local warned = table.concat(window.warnings, "\n")
	for _, said in { '"Bare" rejected: Definition must be', '"Name" rejected: name must be', '"Schema" rejected: inputSchema needs', '"Silent" rejected: description must', '"Timeout" rejected: timeoutMs must' } do
		assert(string.find(warned, said, 1, true), `no {said} in\n{warned}`)
	end
	assert(#window.warnings == 5, warned)
end

local OLD, NEW = "0123456789abcdef", "fedcba9876543210"
local PLUGIN = { sha256 = "abcdef0123456789", destination = "Plugins/Tart.rbxmx", fresh = false, bytes = 1 }

-- A server of another version, as server/src/bridge/server.ts answers one, until `accepts` is set. It takes a second over each request.
local function otherVersion(): any
	local server: any = { isUp = true, accepts = false, applied = {}, state = { git = true, running = OLD, head = OLD, server = { from = OLD, to = NEW, commits = 2 }, plugin = PLUGIN } }
	function server.hears(message: any, reply: (message: any) -> ())
		if message.method == "session/hello" then
			if server.accepts then
				welcome(message, reply)
			else
				reply({ id = message.id, error = { code = -32004, message = "the plugin is version 5 and the server 4" } })
			end
			reply({ method = "updates/state", params = server.state })
			return
		end
		if message.method == "test/linked" then return end
		task.wait(1)
		if message.method == "updates/check" then
			reply({ id = message.id, result = server.state })
		elseif message.method == "server/update-apply" then
			table.insert(server.applied, message.params.commit)
			server.state = { git = true, running = OLD, head = NEW, plugin = PLUGIN }
			reply({ id = message.id, result = { note = "now at fedcba98" } })
		elseif server.state.plugin then
			table.insert(server.applied, message.params.sha256)
			server.state = { git = true, running = OLD, head = server.state.head, server = server.state.server }
			reply({ id = message.id, result = { destination = PLUGIN.destination } })
		else
			reply({ id = message.id, error = { code = -32602, message = "nothing to update" } })
		end
	end
	return server
end

local function rows(window: any): string
	return `{window.says("ServerLine")} [{window.find("ServerUpdate").Interactable}] {window.says("PluginLine")} [{window.find("PluginUpdate").Interactable}]`
end

local OFFERED = "Server: 2 commits behind (fedcba98) [true] Plugin: different build bundled (abcdef01) [true]"

Spec["a window that a server of another version refused can update that server, and connects once it has restarted"] = function()
	local server = otherVersion()
	local window = PanelWindow.open({ settings = { token = "secret" }, hears = server.hears, isUp = function(): boolean return server.isUp end })
	task.wait(A_WHILE)
	-- It dials again by itself, so there is something to end and nothing to begin.
	expect(window, "refused", false, true)
	assert(string.find(window.says("StatusLine"), "version 5 and the server 4", 1, true))
	assert(rows(window) == OFFERED, rows(window))

	window.press("Check")
	task.wait(A_WHILE)
	assert(window.says("ServerLine") == "Server: checking...")
	task.wait(1)
	assert(rows(window) == OFFERED, rows(window))

	window.press("ServerUpdate")
	task.wait(A_WHILE)
	assert(string.find(window.says("ServerLine"), "pulling and rebuilding", 1, true) and not window.find("Check").Interactable)
	window.press("ServerUpdate")
	task.wait(3)
	assert(#server.applied == 1 and server.applied[1] == NEW, table.concat(server.applied, ", "))
	assert(window.says("StatusLine") == "Server now at fedcba98.", window.says("StatusLine"))
	assert(rows(window) == "Server: up to date (fedcba98) [false] Plugin: different build bundled (abcdef01) [true]", rows(window))
	assert(window.find("RestartLine").Visible)
	expect(window, "refused", false, true)

	server.isUp, server.accepts = false, true
	window.socket.Close()
	task.wait(LONG)
	expect(window, "reconnecting", false, true)
	server.isUp, server.state = true, { git = true, running = NEW, head = NEW }
	task.wait(LONG)
	expect(window, "connected", false, true)
	assert(rows(window) == "Server: up to date (fedcba98) [false] Plugin: up to date [false]", rows(window))
	assert(not window.find("RestartLine").Visible)
end

Spec["a second click while the plugin is being installed doesn't turn its success into a failure"] = function()
	local server = otherVersion()
	local window = PanelWindow.open({ settings = { token = "secret" }, hears = server.hears })
	task.wait(A_WHILE)
	window.press("PluginUpdate")
	-- Installed by now, while it asks what is left to update.
	task.wait(1.5)
	window.press("PluginUpdate")
	task.wait(LONG)
	assert(#server.applied == 1 and server.applied[1] == PLUGIN.sha256)
	assert(string.find(window.says("StatusLine"), "Plugin installed to Plugins/Tart.rbxmx", 1, true), window.says("StatusLine"))
	assert(rows(window) == "Server: 2 commits behind (fedcba98) [true] Plugin: up to date [false]", rows(window))
end

Spec["what lets Tart connect Rojo is offered only while it's missing, and added on a click"] = function()
	local server = otherVersion()
	local added: { string } = {}
	server.state = { git = true, running = NEW, head = NEW, rojo = { sha256 = "d00d", destination = "Plugins/Rojo.rbxm" } }
	local window = PanelWindow.open({ settings = { token = "secret" }, hears = function(message, reply)
		if message.method ~= "rojo/update-apply" then return server.hears(message, reply) end
		table.insert(added, message.params.sha256)
		server.state = { git = true, running = NEW, head = NEW }
		reply({ id = message.id, result = { destination = "Plugins/Rojo.rbxm" } })
	end })
	task.wait(A_WHILE)
	local line = window.find("RojoLine")
	assert(line.Parent.Visible and string.find(line.Text, "let Tart connect it", 1, true), line.Text)
	window.press("RojoUpdate")
	task.wait(LONG)
	assert(#added == 1 and added[1] == "d00d", table.concat(added, ", "))
	assert(not line.Parent.Visible and string.find(window.says("StatusLine"), "Added to Rojo", 1, true), window.says("StatusLine"))
end

Spec["a refused window that is disconnected stays so, and one with a wrong token waits for the person"] = function()
	local server = otherVersion()
	local window = PanelWindow.open({ settings = { token = "secret" }, hears = server.hears })
	task.wait(A_WHILE)
	window.press("Disconnect")
	task.wait(LONG)
	expect(window, "not connected", true, false)
	assert(window.socket == nil and #window.dialled == 1)
	assert(rows(window) == "Server: connect to check [false] Plugin: connect to check [false]", rows(window))

	local unauthorized = PanelWindow.open({ settings = { token = "wrong" }, hears = function(message, reply)
		reply({ id = message.id, error = { code = -32001, message = "invalid token" } })
	end })
	task.wait(LONG)
	expect(unauthorized, "refused", true, false)
	assert(unauthorized.socket == nil and #unauthorized.dialled == 1, "it goes on with a token that is wrong")
end

return Spec
