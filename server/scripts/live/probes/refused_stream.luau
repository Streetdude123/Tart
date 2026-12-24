-- What a stream says when nothing listens at ARGS.url.
local HttpService = game:GetService("HttpService")
local heard: { status: any, text: string? } = { status = nil, text = nil }
local closed = false
local client = HttpService:CreateWebStreamClient(Enum.WebStreamClientType.WebSocket, { Url = ARGS.url })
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
