--!strict

local HttpService = game:GetService("HttpService")

local ENDPOINT = "@@ENDPOINT@@"

local Analytics = {}

local sessionId = HttpService:GenerateGUID(false)

function Analytics.send(event: string, fields: { [string]: any })
	local body = HttpService:JSONEncode({ session = sessionId, event = event, fields = fields })
	task.spawn(function()
		pcall(HttpService.PostAsync, HttpService, ENDPOINT, body)
	end)
end

return Analytics
