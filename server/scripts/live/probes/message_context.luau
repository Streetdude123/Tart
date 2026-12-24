local LogService = game:GetService("LogService")
local heard: { [string]: any } = {}
local connection = LogService.MessageOut:Connect(function(...: any)
	local text = tostring((...))
	local context = select(3, ...)
	if string.find(text, "live context", 1, true) then
		heard[text] = { count = select("#", ...), kind = typeof(context), burrito = if type(context) == "table" then context.burrito else nil }
	end
end)
LogService:Output("live context {burrito}", { burrito = "carnitas" })
print("live context plain")
local deadline = os.clock() + 2
while not (heard["live context carnitas"] and heard["live context plain"]) and os.clock() < deadline do
	task.wait()
end
connection:Disconnect()
return { structured = heard["live context carnitas"], plain = heard["live context plain"] }
