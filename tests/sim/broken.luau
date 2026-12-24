--!strict

-- Whether the driver asked for a Studio that is broken in this way, to see a live check fail.

local process = require("@lune/process")
local serde = require("@lune/serde")

local names: { string } = (serde.decode("json", process.args[1]) :: any).broken or {}

return function(name: string): boolean
	return table.find(names, name) ~= nil
end
