-- Whether an HTTP request of this Studio still finishes, asked without waiting for one that never does.
local sent: boolean? = nil
task.spawn(function()
	sent = pcall(game:GetService("HttpService").RequestAsync, game:GetService("HttpService"), { Url = ARGS.url, Method = "POST", Body = "x" })
end)
-- Studio may send one at a time, and the original's poll, still open after its test, holds that turn for up to 20 s.
local deadline = os.clock() + 30
while sent == nil and os.clock() < deadline do
	task.wait()
end
return if sent == nil then "stuck" elseif sent then "answered" else "refused"
