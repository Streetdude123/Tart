--!strict

-- The one way a value becomes JSON, whether it crosses to the game's VM or to the server.

local HttpService = game:GetService("HttpService")

local Serialize = require(script.Parent.Serialize)

-- Raises what JSONEncode raises for a value JSON can't hold.
return function(value: any): string
	local ok, encoded = pcall(HttpService.JSONEncode, HttpService, value)
	if ok and utf8.len(encoded) then return encoded end
	-- Only bytes that aren't UTF-8 can be helped, and looking for them is only worth it once something failed.
	return HttpService:JSONEncode(Serialize.Encodable(value))
end
