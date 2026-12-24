--!strict

-- Whether the driver asked for a Studio that is broken in this way, to see a live check fail.

local process = require("@lune/process")
local serde = require("@lune/serde")

-- The offline specs use parts of the sim without a driver.
local names: { string } = if process.args[1] then (serde.decode("json", process.args[1]) :: any).broken or {} else {}

return function(name: string): boolean
	return table.find(names, name) ~= nil
end
