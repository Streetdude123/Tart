-- What a stream says when nothing listens at ARGS.url.
local HttpService = game:GetService("HttpService")
local heard: { status: any, text: string? } = { status = nil, text = nil }
local closed = false
local opened, client: any = nil, nil
-- A plugin beside this one that finds no server takes a stream for a moment at every try.
local giveUp = os.clock() + 5
repeat
	opened, client = pcall(HttpService.CreateWebStreamClient, HttpService, Enum.WebStreamClientType.WebSocket, { Url = ARGS.url })
	if not opened then task.wait(0.1) end
until opened or os.clock() > giveUp
assert(opened, client)
client.Error:Connect(function(status: any, text: any)
	heard.status, heard.text = status, tostring(text)
end)
client.Closed:Connect(function()
	closed = true
end)
local deadline = os.clock() + 8
while not (heard.text and closed) and os.clock() < deadline do
	task.wait()
	if heard.text then deadline = math.min(deadline, os.clock() + 1) end
end
pcall(client.Close, client)
return { status = heard.status, text = heard.text, closed = closed }
