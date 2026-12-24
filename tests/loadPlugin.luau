--!strict

-- Loads a plugin module with stand-ins for what Studio gives it: `task`, `game`, and the modules it
-- requires through `script`, looked up by name.

local fs = require("@lune/fs")
local luau = require("@lune/luau")
local task = require("@lune/task")

export type StandIns = {
	modules: { [string]: any }?,
	globals: { [string]: any }?,
}

local function node(name: string): any
	return setmetatable({ name = name }, {
		__index = function(self: any, key: string): any
			return if key == "Parent" then self else node(key)
		end,
	})
end

return function(path: string, standIns: StandIns?): any
	local given: StandIns = standIns or {}
	local modules: { [string]: any } = given.modules or {}
	local environment: { [string]: any } = {
		task = task,
		script = node("script"),
		require = function(target: any): any
			local found: any = modules[target.name]
			assert(found ~= nil, `{path} requires {target.name}, which the test doesn't stand in for`)
			return found
		end,
	}
	for name: string, value: any in given.globals or ({} :: { [string]: any }) do
		environment[name] = value
	end
	local chunk = luau.load(fs.readFile(`src/plugin/{path}.luau`), { debugName = path, environment = environment } :: any)
	return chunk()
end
