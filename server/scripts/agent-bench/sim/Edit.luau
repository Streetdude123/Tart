--!strict

-- A place in edit, without Studio: `lune run Edit <json>` runs what is POSTed to it on Lune's own Instances and prints
-- "ready" once it listens. Real Instances and properties, but no playtest, no layout, and none of what
-- the engine works out, such as Position: an agent here trips over that, so its costs say nothing about Studio.

local fs = require("@lune/fs")
local luau = require("@lune/luau")
local net = require("@lune/net")
local process = require("@lune/process")
local roblox: any = require("@lune/roblox")
local serde = require("@lune/serde")
local task = require("@lune/task")

local config: { port: number, globalName: string, query: string, serialize: string } = serde.decode("json", process.args[1])

local place = roblox.Instance.new("DataModel")
place.Name = "TartLiveFixture"

roblox.implementMethod("HttpService", "JSONEncode", function(_: any, value: any): string return serde.encode("json", value) end)
roblox.implementMethod("HttpService", "JSONDecode", function(_: any, text: string): any return serde.decode("json", text) end)
roblox.implementMethod("HttpService", "RequestAsync", function(_: any, options: any): any
	return net.request({ url = options.Url, method = options.Method, body = options.Body })
end)
roblox.implementMethod("ScriptEditorService", "GetEditorSource", function(_: any, script: any): string return script.Source end)
roblox.implementMethod("ScriptEditorService", "UpdateSourceAsync", function(_: any, script: any, change: (string) -> string?)
	local source = change(script.Source)
	if source then script.Source = source end
end)
roblox.implementMethod("ChangeHistoryService", "TryBeginRecording", function(): string return "recording" end)
roblox.implementMethod("ChangeHistoryService", "FinishRecording", function() end)
roblox.implementMethod("ChangeHistoryService", "SetWaypoint", function() end)

local lines: { string } = {}
local function logger(kind: string): (...any) -> ()
	return function(...: any)
		local words = {}
		for _, word in { ... } do table.insert(words, tostring(word)) end
		table.insert(lines, `  [{kind}] {table.concat(words, " ")}`)
	end
end

-- The links probe asks for a service Lune's Instances don't have.
local game = setmetatable({}, {
	__index = function(_: any, key: string): any
		if key == "GetService" or key == "FindService" then
			return function(_: any, name: string): any
				if name == "PluginConnectionService" then
					return { GetPluginConnectionsOfType = function() return {} end }
				end
				return place:GetService(name)
			end
		end
		local value = place[key]
		if type(value) ~= "function" then return value end
		return function(_: any, ...: any): any return value(place, ...) end
	end,
})

local environment: { [string]: any } = {
	game = game,
	workspace = place:GetService("Workspace"),
	typeof = (roblox :: any).typeof or typeof,
	task = task,
	print = logger("print"),
	warn = logger("warn"),
}
for name, value in roblox do
	if environment[name] == nil then environment[name] = value end
end
environment.Enum = setmetatable({}, { __index = function(_: any, key: string): any
	if key == "PluginConnectionTargetType" then return { Test = "Test" } end
	return roblox.Enum[key]
end })

-- As Studio does, a module runs once and keeps what it returned.
local required: { [any]: any } = {}
environment.require = function(module: any): any
	if required[module] == nil then
		local own = table.clone(environment)
		own.script = module
		required[module] = (luau.load(module.Source, { debugName = module.Name, environment = own }) :: any)()
	end
	return required[module]
end

-- The product's own helpers and its own way of writing an answer, as far as they need no engine.
local loaded: { [string]: any } = {}
local function load(path: string): any
	if loaded[path] == nil then
		local own = table.clone(environment)
		own.require = function(wanted: any): any return wanted end
		own.script = setmetatable({}, { __index = function() error(`{path} needs a module the simulator doesn't load`) end })
		loaded[path] = (luau.load(fs.readFile(path), { debugName = path, environment = own }) :: any)()
	end
	return loaded[path]
end
local query = load(config.query)
local helpers: { [string]: any } = { Find = query.Find, Rows = query.Rows, Count = query.Count, Grep = query.Grep, state = {} }
function helpers.Make(className: string, properties: { [string]: any }?, parent: any): any
	local made = roblox.Instance.new(className)
	for name, value in properties or {} do
		if name ~= "Parent" then made[name] = value end
	end
	made.Parent = if parent then parent elseif properties then properties.Parent else nil
	return made
end
environment[config.globalName] = helpers

local okSerialize, serialize = pcall(load, config.serialize)
local function render(value: any): string
	if type(value) == "string" then return value end
	if okSerialize then
		local ok, text = pcall(serialize.Render, value)
		if ok then return text end
	end
	local ok, text = pcall(serde.encode, "json", value)
	return if ok then text else tostring(value)
end

local function run(code: string): any
	lines = {}
	local ok, value = pcall(function(): any
		return (luau.load(code, { debugName = "snippet", environment = environment }) :: any)()
	end)
	return { ok = ok, text = if ok then render(value) else tostring(value), value = if ok and type(value) ~= "table" and type(value) ~= "userdata" then value else nil, logs = lines }
end

net.serve(config.port, function(request)
	return serde.encode("json", run(request.body))
end)
print("ready")
