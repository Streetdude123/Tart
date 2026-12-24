--!strict

-- What to tell an agent about anything `error` was called with, tables and nil included.

local Host = require(script.Parent.Host)
local Serialize = require(script.Parent.Serialize)

local Failure = {}

function Failure.Text(problem: any): string
	if type(problem) == "string" then return Host.Explain(problem) end
	if problem == nil then return "error() was called without a message" end
	-- An error object that can describe itself does it better than its fields would.
	local described: boolean, own: any = pcall(tostring, problem)
	if described and not string.find(own, "^table: 0x") then return own end
	local rendered: boolean, fields: any = pcall(Serialize.Render, problem)
	return if rendered then fields else `an error {typeof(problem)} that can't be read`
end

return Failure
