-- Opens streams to ARGS.url until this DataModel gets no more, and keeps them.
local HttpService = game:GetService("HttpService")
local held = gizmo.state.liveStreams or {}
gizmo.state.liveStreams = held
for _ = 1, 10 do
	local ok, client = pcall(HttpService.CreateWebStreamClient, HttpService, Enum.WebStreamClientType.WebSocket, { Url = ARGS.url })
	if not ok then return { held = #held, refused = tostring(client) } end
	table.insert(held, client)
end
return { held = #held }
