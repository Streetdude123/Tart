--!strict

-- The game's side of Exec/GameVm.luau: Gizmo's own modules, loaded in the game's VM, and the one
-- function the plugin calls them through. `home` is the script they came in, which stays in the game.

local root = script.Parent

return function(home: Instance, plugin: BindableFunction): (...any) -> ...any
	-- First: everything below is built on it.
	local Deadline = require(root.Exec.Deadline)
	local Host: any = require(root.Exec.Host)
	Host.Connect(plugin, home)

	local Bridge: any = require(root.Bridge)
	local Env: any = require(root.Env)
	local Libs = require(root.Exec.Libs)
	local Marks: any = require(root.Lib.Marks)
	local Part = require(root.Timeline.Part)
	local Query = require(root.Lib.Query)
	local Snippet = require(root.Exec.Snippet)
	local Wire = require(root.Exec.Wire)

	-- A script's text is only readable in the plugin, so what needs it is asked there.
	function Env.Grep(target: any, pattern: string): { string }
		if type(target) == "string" then return Query.Grep(target, pattern) end
		return Host.Ask("Query", "Grep", target, pattern)
	end

	function Env.Rows(instances: { Instance }, fields: { [any]: any }?): { any }
		local column: any = if fields then table.find(fields :: any, "lines") else nil
		if not column then return Query.Rows(instances, fields :: any) end

		local counts: { [Instance]: number? } = {}
		for index: number, row: any in Host.Ask("Query", "Rows", instances, { "lines" }) do
			counts[instances[index]] = row.lines
		end
		local readable: { [any]: any } = table.clone(fields :: any)
		table.remove(readable, column)
		readable.lines = function(instance: Instance): any
			return counts[instance]
		end
		return Query.Rows(instances, readable)
	end

	local operations: { [string]: (...any) -> ...any } = {
		Learn = Bridge.Learn,
		Marks = function(method: string, ...: any): ...any
			return Marks[method](...)
		end,
		Seed = Bridge.Seed,
		Snippet = function(request: any): any
			request.deadline = Deadline.Receive(request.deadline)
			return Snippet.Run(request)
		end,
		SyncLibs = Libs.Sync,
		Timeline = Part.Run,
	}

	-- Anything else is a dotted path on `gizmo`, like "Game.Run".
	local function find(operation: string): any
		local found: any = operations[operation]
		if found then return found end
		found = Env
		for key in string.gmatch(operation, "[^%.]+") do
			found = found[key]
		end
		return found
	end

	local function call(operation: string, ...: any): ...any
		return find(operation)(...)
	end

	return Wire.Answer(function(packed: string): string
		local reply: string = Wire.Pack(call(Wire.Unpack(packed)))
		-- So whatever the caller does next sees every ctx write this made.
		Bridge.Flush()
		return reply
	end)
end
