--!strict

-- Whether the driver asked for a Studio that is broken in this way, to see a live check fail.

local process = require("@lune/process")
local serde = require("@lune/serde")

-- The offline specs use parts of the sim without a driver, and their argument is a filter.
local driven: boolean, setup: any = pcall(serde.decode :: any, "json", process.args[1] or "{}")
local names: { string } = if driven and type(setup) == "table" then setup.broken or {} else {}

return function(name: string): boolean
	return table.find(names, name) ~= nil
end
