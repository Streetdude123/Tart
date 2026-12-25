--!strict

-- Scripts, RemoteFunctions and the debugger for the simulated Studio, enough to run the live fixture's own scripts.
--
-- What it copies, measured in Studio 0.751: a test runs the Source its scripts had as it started; logpoints set in edit
-- carry over to each DataModel as it starts, run before their line and see its variables; a breakpoint on a line with
-- no code moves down; a condition fires on every call of a function, but once for each run of a loop. Unlike Studio, a
-- line has code when a statement starts it, which the scripts run here keep to.

local luau = require("@lune/luau")

local DataModel = require("./DataModel")
local PluginLinks = require("./PluginLinks")
local broken = require("./broken")

local Scripts = {}

local LOADED_FROM = { "LuaSourceContainer", "BaseScript" }

function Scripts.isInstance(value: any): boolean
	return type(value) == "table" and rawget(value, "isInstance") == true
end

local methods: any = {}

function methods.IsA(self: any, class: string): boolean
	local raw = rawget(self, "raw")
	return raw.ClassName == class or raw.Source ~= nil and table.find(LOADED_FROM, class) ~= nil and (class ~= "BaseScript" or raw.ClassName ~= "ModuleScript")
end
function methods.GetActor(): any
	return nil
end
function methods.GetFullName(self: any): string
	return if self.Parent and self.Parent.Parent then `{self.Parent:GetFullName()}.{self.Name}` elseif self.Parent then `{self.Parent.Name}.{self.Name}` else self.Name
end
function methods.IsDescendantOf(self: any, ancestor: any): boolean
	local at = self.Parent
	while at and at ~= ancestor do
		at = at.Parent
	end
	return at ~= nil
end
function methods.FindFirstChildOfClass(self: any, class: string): any
	for _, child in self:GetChildren() do
		if child.ClassName == class then return child end
	end
	return nil
end

function methods.FindFirstChild(self: any, name: string): any
	for _, child in rawget(self, "children") do
		if child.Name == name then return child end
	end
	return nil
end
function methods.WaitForChild(self: any, name: string): any
	return methods.FindFirstChild(self, name) or error(`the sim has no {self.Name}.{name}`)
end
function methods.GetPropertyChangedSignal(self: any): any
	return rawget(self, "changed")
end
function methods.Destroy(self: any)
	self.Parent = nil
	rawset(self, "isDestroyed", true)
	methods.ClearAllChildren(self)
end

function methods.ClearAllChildren(self: any)
	for _, child in table.clone(rawget(self, "children")) do
		child:Destroy()
	end
end
function methods.AddTag(self: any, tag: string)
	self[`#{tag}`] = true
end
function methods.RemoveTag(self: any, tag: string)
	self[`#{tag}`] = nil
end
function methods.GetChildren(self: any): { any }
	return table.clone(rawget(self, "children"))
end

-- The top of the tree an instance is in.
function Scripts.root(instance: any): any
	while instance.Parent do
		instance = instance.Parent
	end
	return instance
end

function Scripts.new(className: string, name: string, parent: any?, source: string?): any
	local raw: any = { ClassName = className, Name = name, Source = source, Archivable = true }
	local self: any = setmetatable({ isInstance = true, raw = raw, children = {}, changed = PluginLinks.signal(), points = {}, origin = nil }, {
		__index = function(self: any, key: string): any
			if methods[key] then return methods[key] end
			if raw[key] ~= nil then return raw[key] end
			return methods.FindFirstChild(self, key)
		end,
		__newindex = function(self: any, key: string, value: any)
			local before, top = raw[key], Scripts.root(self)
			if key == "Parent" then
				if rawget(self, "isDestroyed") then
					error(`The Parent property of {raw.Name} is locked, current parent: NULL, new parent {if value then value.Name else "NULL"}`)
				end
				if value == self then error(`Attempt to set {raw.Name} as its own parent`) end
				local leaving = rawget(top, "onLeaving")
				if leaving and raw.Parent and not (value and Scripts.root(value) == top) then leaving(self) end
				if raw.Parent then
					local siblings = rawget(raw.Parent, "children")
					table.remove(siblings, table.find(siblings, self) :: number)
				end
				if value then table.insert(rawget(value, "children"), self) end
			end
			if key == "Source" and broken("Source comes back changed") and raw.Source and string.find(raw.Source, "TART_ORIGINAL", 1, true) then value ..= "\n" end
			raw[key] = value
			for _, tree in { top, Scripts.root(self) } do
				local heard = rawget(tree, "onChange")
				if heard then
					heard(self, key, before, value)
					break
				end
			end
			if key == "Source" then rawget(self, "changed").fire() end
		end,
	} :: any)
	self.Parent = parent
	return self
end

-- As a test copies the place. Each copy knows which script of the edit place it came from.
function Scripts.copy(from: any, parent: any?): any
	local raw = rawget(from, "raw")
	local made = Scripts.new(raw.ClassName, raw.Name, parent, raw.Source)
	rawset(made, "origin", rawget(from, "origin") or from)
	for _, child in rawget(from, "children") do
		Scripts.copy(child, made)
	end
	return made
end

function Scripts.each(root: any, visit: (instance: any) -> ())
	for _, child in rawget(root, "children") do
		visit(child)
		Scripts.each(child, visit)
	end
end

-- Whether a breakpoint can sit on each line, and the loop it's in, named by the line that starts that.
local function linesOf(source: string): ({ string }, { boolean }, { [number]: number })
	local lines: { string } = string.split((string.gsub(source, "\r\n", "\n")), "\n")
	local hasCode: { boolean }, loopOf: { [number]: number } = {}, {}
	for index, line in lines do
		local word = string.match(line, "^%s*([%w_]*)") :: string
		hasCode[index] = word ~= "" and word ~= "end" and word ~= "else" and word ~= "elseif" and word ~= "until"
		if word ~= "for" and word ~= "while" then continue end
		local indent = string.match(line, "^%s*") :: string
		for inner = index + 1, #lines do
			if string.match(lines[inner], `^{indent}end`) then break end
			loopOf[inner] = index
		end
	end
	return lines, hasCode, loopOf
end

-- Runs a script or module of the game, with the logpoints it had as its DataModel started.
function Scripts.run(instance: any, environment: { [string]: any }): any
	local lines, hasCode, loopOf = linesOf(instance.Source)
	local fired: { [number]: boolean } = {}
	local points = rawget(instance, "points")
	local env = table.clone(environment)
	env.LINE = function(line: number)
		for inner, loop in loopOf do
			if loop == line then fired[inner] = nil end
		end
		local point = points[line]
		if not point or not point.Condition or fired[line] then return end
		if loopOf[line] then fired[line] = true end
		point.test = point.test or luau.load(`return {point.Condition}`, { environment = { _G = environment._G } } :: any)
		point.test()
	end
	env.LOG = function() end
	for index, line in lines do
		if not hasCode[index] then continue end
		local point = points[index]
		lines[index] = `LINE({index}); {if point and point.LogMessage then `LOG({point.LogMessage}); ` else ""}{line}`
	end
	env.script = instance
	return luau.load(table.concat(lines, "\n"), { debugName = instance.Name, environment = env } :: any)()
end

-- ScriptDebuggerService in one DataModel.
function Scripts.Debugger(stops: any): any
	-- The rest of the service is in Debugger.luau.
	for name, method in {
		AddBreakpoint = function(_: any, instance: any, options: any): any
			local _, hasCode = linesOf(instance.Source)
			local line = options.Line
			while line <= #hasCode and not hasCode[line] do
				line += 1
			end
			if line > #hasCode then return { Line = options.Line, Verified = false, Message = "no code there" } end
			rawget(instance, "points")[line] = { Condition = options.Condition, LogMessage = options.LogMessage }
			return { Line = line, Verified = true, Message = "" }
		end,
		RemoveBreakpoint = function(_: any, instance: any, line: number)
			if broken("breakpoints stay") then return end
			rawget(instance, "points")[line] = nil
		end,
	} do
		rawset(stops, name, method)
	end
	return stops
end

-- Gives a DataModel that is starting the logpoints the edit place has right now.
function Scripts.carryPoints(root: any)
	Scripts.each(root, function(instance)
		rawset(instance, "points", table.clone(rawget(rawget(instance, "origin"), "points")))
	end)
end

-- One side's end of a RemoteFunction. `test` holds everyone's handlers, by remote and side: "server" or a client's player.
function Scripts.link(remote: any, test: { [string]: { [any]: any } }, side: any)
	local handlers: { [any]: any } = test[remote.Name] or {}
	test[remote.Name] = handlers
	local meta = getmetatable(remote) :: any
	local index = meta.__index
	meta.__newindex = function(_: any, key: string, value: any)
		assert(key == "OnServerInvoke" or key == "OnClientInvoke", `the sim has no {key} on a RemoteFunction`)
		handlers[side] = value
	end
	local function call(to: any, ...: any): ...any
		while not handlers[to] do
			DataModel.task.wait()
		end
		return handlers[to](...)
	end
	meta.__index = function(self: any, key: string): any
		if key == "InvokeServer" then
			return function(_: any, ...: any): ...any return call("server", side, ...) end
		elseif key == "InvokeClient" then
			return function(_: any, player: any, ...: any): ...any return call(player, ...) end
		end
		return index(self, key)
	end
end

return Scripts
