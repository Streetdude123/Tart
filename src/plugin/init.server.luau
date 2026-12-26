--!strict

-- This runs in every DataModel Studio has open. The edit one gets the panel and the toolbar; a
-- playtest's server and clients get the same tools with no UI at all, because the plugin is
-- loaded into those too and that is what makes a live context reachable.

local HttpService = game:GetService("HttpService")
local RunService = game:GetService("RunService")

local Bridge = require(script.Bridge)
local Scope = require(script.Exec.Scope)
local LogBuffer = require(script.Log.Buffer)
local Crashes = require(script.Playtest.Crashes)
local Loans = require(script.Playtest.Loans)
local LogErrors = require(script.Log.Errors)

local DEFAULT_PORT = "8792"

-- Started before anything else can log: get_logs is only useful if it was already recording when
-- the interesting error happened.
if not RunService:IsEdit() then LogBuffer.heard = LogErrors.Heard end
if RunService:IsEdit() then
	local Steps = require(script.Exec.Steps)
	LogBuffer.isNoise = Steps.IsUndoNoise
	Steps.Listen()
end
LogBuffer.Start()
local unloading: any = (plugin :: any).Unloading
unloading:Connect(Scope.CleanAll)
-- Before the callback goes with the plugin, or the next error would freeze the DataModel.
unloading:Connect(Crashes.Stop)
unloading:Connect(Loans.ReturnAll)

-- An unsaved place reports PlaceId 0, which the server refuses. This GUID stands in for it and is
-- stored per-machine so the place keeps its identity across sessions.
local function getPlaceGuid(): string
	local guid = plugin:GetSetting("placeGuid")
	if not guid then
		guid = HttpService:GenerateGUID(false)
		plugin:SetSetting("placeGuid", guid)
	end
	return guid
end

Bridge.Init(script.Tools, { GetPlaceGuid = getPlaceGuid })

if not RunService:IsEdit() then
	if RunService:IsClient() then require(script.Lib.Play.Prompts).Listen() end
	require(script.Playtest.Attach).Start()
	-- studio caps live WebStreamClients per process and an unclosed one keeps its slot after the test ends
	plugin.Unloading:Connect(Bridge.Unload)
	return
end

local Panel = require(script.Panel)

local PLUGIN_ICON = "rbxassetid://138864656494267"

local toolbar = plugin:CreateToolbar("Tart")
local button = toolbar:CreateButton(
	"TartBridge",
	"Toggle the Tart MCP bridge panel to connect AI coding agents to Roblox Studio.",
	PLUGIN_ICON,
	"Tart"
)
button.ClickableWhenViewportHidden = true

local widget = plugin:CreateDockWidgetPluginGuiAsync(
	"Tart_Panel",
	DockWidgetPluginGuiInfo.new(Enum.InitialDockState.Float, false, false, 320, 360, 200, 180)
)
widget.Title = "Tart"

local port = plugin:GetSetting("port") or DEFAULT_PORT
local token = plugin:GetSetting("token")

-- Mounted once, up front. The panel's setters all reach into widgets Mount creates, so touching
-- any of them beforehand is a nil index -- and remounting per click would stack whole trees.
Panel.Mount(widget)
Panel.PortInput.Text = port
Panel.TokenInput.Text = token or ""

local function connect()
	if not token or token == "" then
		Panel.SetSignal("Fault")
		Panel.SetStatusWord("no token")
		Panel.SetStatusLine("Paste the auth token from `npm run token` first.")
		Panel.SetTokenOpen(true)
		return
	end
	Bridge.Connect(port, token)
end

Panel.PortChanged:Connect(function(new: string)
	port = if new ~= "" then new else DEFAULT_PORT
	plugin:SetSetting("port", port)
end)

Panel.TokenChanged:Connect(function(new: string)
	token = new
	plugin:SetSetting("token", new)
end)

Panel.ConnectRequested:Connect(connect)
Panel.DisconnectRequested:Connect(Bridge.Disconnect)

-- The server only reports what could be updated; nothing is pulled or written until a button in
-- this panel is clicked. The state arrives on connect and whenever Check is pressed.
local updates: Bridge.UpdatesState? = nil

local function short(commit: string?): string
	return if commit then string.sub(commit, 1, 8) else "?"
end

local function showUpdates()
	local u = updates
	if not u then
		Panel.SetUpdates({ server = "Server: connect to check", serverAction = false, plugin = "Plugin: connect to check", pluginAction = false })
		return
	end
	local server = if not u.git
		then `Server: can't self-update -- {u.gitProblem or "git unavailable"}`
		elseif u.server then `Server: {u.server.commits} commit{if u.server.commits == 1 then "" else "s"} behind ({short(u.server.to)})`
		else `Server: up to date ({short(u.head)})`
	local plugin = if u.plugin
		then `Plugin: {if u.plugin.fresh then "not installed" else "different build bundled"} ({string.sub(u.plugin.sha256, 1, 8)})`
		else "Plugin: up to date"
	local restart = if u.running and u.head and u.running ~= u.head
		then `Server on disk is {short(u.head)} but {short(u.running)} is running. The bridge restarts itself; open chats need a new session.`
		else nil
	Panel.SetUpdates({ server = server, serverAction = u.server ~= nil, plugin = plugin, pluginAction = u.plugin ~= nil, rojo = if u.rojo then "Rojo: let Tart connect it to your project" else nil, restart = restart })
	if u.server then
		print(`[Tart] server update available: {u.server.commits} commit(s) behind. Open the Tart panel to apply it.`)
	end
	if u.plugin then
		print(`[Tart] plugin update available ({string.sub(u.plugin.sha256, 1, 8)}). Open the Tart panel to apply it.`)
	end
end

Bridge.OnStatus(function(signal: string, word: string, line: string, isTrying: boolean)
	Panel.SetSignal(signal)
	Panel.SetStatusWord(word)
	Panel.SetStatusLine(line)

	Panel.SetConnectEnabled(not isTrying)
	Panel.SetDisconnectEnabled(isTrying)
	if signal ~= "Live" then
		updates = nil
		showUpdates()
	end
end)

Bridge.OnUpdates(function(state)
	updates = state
	showUpdates()
end)

Panel.CheckUpdatesRequested:Connect(function()
	Panel.SetUpdates({ server = "Server: checking...", serverAction = false, plugin = "Plugin: checking...", pluginAction = false, checking = true })
	local ok, state = Bridge.CheckUpdates()
	if ok then
		updates = state
	else
		Panel.SetStatusLine(`Couldn't check: {state}`)
	end
	showUpdates()
end)

local function apply(kind: "server" | "plugin" | "rojo", id: string, busy: { server: string, plugin: string }, say: (ok: boolean, detail: string) -> string)
	Panel.SetUpdates({ server = busy.server, serverAction = false, plugin = busy.plugin, pluginAction = false, checking = true })
	Panel.SetStatusLine(say(Bridge.ApplyUpdate(kind, id)))
	local checked, state = Bridge.CheckUpdates()
	updates = if checked then state else updates
	showUpdates()
end

Panel.ServerUpdateRequested:Connect(function()
	if updates and updates.server then
		apply("server", updates.server.to, { server = "Server: pulling and rebuilding...", plugin = "Plugin: wait" }, function(ok, detail)
			return if ok then `Server {detail}.` else `Server update failed: {detail}`
		end)
	end
end)

Panel.PluginUpdateRequested:Connect(function()
	if updates and updates.plugin then
		apply("plugin", updates.plugin.sha256, { server = "Server: wait", plugin = "Plugin: installing..." }, function(ok, detail)
			return if ok then `Plugin installed to {detail}. Restart Studio to load it.` else `Plugin update failed: {detail}`
		end)
	end
end)

Panel.RojoAddRequested:Connect(function()
	if updates and updates.rojo then
		apply("rojo", updates.rojo.sha256, { server = "Server: wait", plugin = "Plugin: wait" }, function(ok, detail)
			return if ok then "Added to Rojo. Restart Studio, and Tart can connect it." else `Couldn't add it to Rojo: {detail}`
		end)
	end
end)

button.Click:Connect(function()
	widget.Enabled = not widget.Enabled
end)

plugin.Unloading:Connect(function()
	Bridge.Unload()
	Panel.Destroy()
end)

if token and token ~= "" then
	connect()
end

local recovered, stuck = require(script.Playtest.Swap).Recover()
if #recovered > 0 then
	warn(`[Tart] Studio stopped while a playtest with changed scripts was starting; put back the original Source of {table.concat(recovered, ", ")}`)
end
if stuck then
	warn(`[Tart] {stuck}`)
end
