-- What the offline stand-ins take for granted about the engine, as one short answer each, so Studio's can be
-- compared with theirs. Errors are classed, not quoted, since their text carries paths.
-- ARGS.url is somewhere that answers a POST and a WebSocket; ARGS.only lists the facts to ask, or is nil for all.
local HttpService = game:GetService("HttpService")

local facts: { [string]: () -> string } = {}

local function outcome(ok: boolean, whenOk: string?): string
	return if ok then whenOk or "allowed" else "refused"
end

local function encoded(value: any): string
	local ok, text = pcall(HttpService.JSONEncode, HttpService, value)
	return if ok then text else "refused"
end

function facts.deferOrder()
	local order = {}
	local function mark(name: string)
		return function()
			table.insert(order, name)
		end
	end
	task.defer(function()
		table.insert(order, "first deferred")
		task.defer(mark("nested deferred"))
	end)
	task.defer(mark("second deferred"))
	task.spawn(mark("spawned"))
	table.insert(order, "caller")
	task.wait()
	task.wait()
	return table.concat(order, ", ")
end

-- A thread that defers itself and then yields.
function facts.deferSelf()
	local back = false
	task.spawn(function()
		task.defer(coroutine.running())
		coroutine.yield()
		back = true
	end)
	task.wait()
	task.wait()
	return if back then "resumed" else "lost"
end

function facts.eventOrder()
	local event = Instance.new("BindableEvent")
	local order = {}
	for _, name in { "first", "second" } do
		event.Event:Connect(function()
			table.insert(order, `{name} listener`)
		end)
	end
	event:Fire()
	table.insert(order, "caller")
	task.wait()
	task.wait()
	return table.concat(order, ", ")
end

local function heardAfter(wait: () -> ()): boolean
	local text = `[facts] {math.random(1, 1e9)}`
	local heard = false
	local connection = game:GetService("LogService").MessageOut:Connect(function(message: string)
		heard = heard or message == text
	end)
	print(text)
	wait()
	local inTime = heard
	task.wait(0.2)
	assert(heard, "the print never reached MessageOut")
	connection:Disconnect()
	return inTime
end

function facts.printBeforeYield()
	return if heardAfter(function() end) then "heard" else "not heard"
end

function facts.printAfterDefer()
	return if heardAfter(function()
		task.defer(coroutine.running())
		coroutine.yield()
	end) then "heard" else "not heard"
end

function facts.printOrder()
	local mark = `[facts] {math.random(1, 1e9)} `
	local heard = {}
	local connection = game:GetService("LogService").MessageOut:Connect(function(message: string)
		if string.sub(message, 1, #mark) == mark then table.insert(heard, string.sub(message, #mark + 1)) end
	end)
	for index = 1, 5 do
		print(mark .. index)
	end
	task.wait(0.2)
	connection:Disconnect()
	return table.concat(heard, " ")
end

function facts.logHistoryAtOnce()
	local text = `[facts] {math.random(1, 1e9)}`
	local function holds(): boolean
		for _, line in game:GetService("LogService"):GetLogHistory() do
			if line.message == text then return true end
		end
		return false
	end
	print(text)
	if holds() then return "has the line" end
	task.wait(0.2)
	assert(holds(), "the print never reached the history")
	return "lacks the line"
end

function facts.printAfterTwoFrames()
	return if heardAfter(function()
		task.wait()
		task.wait()
	end) then "heard" else "not heard"
end

function facts.cancelWaiting()
	return outcome(pcall(task.cancel, task.spawn(task.wait, 1)))
end

function facts.cancelFinished()
	return outcome(pcall(task.cancel, task.spawn(function() end)))
end

function facts.cancelSelf()
	local result = "never came back"
	task.spawn(function()
		result = outcome(pcall(task.cancel, coroutine.running()))
	end)
	return result
end

-- The thread that is waiting for this one to yield.
function facts.cancelCaller()
	local caller = coroutine.running()
	local result = "never came back"
	task.spawn(function()
		result = outcome(pcall(task.cancel, caller))
	end)
	return result
end

local function bindable(answer: (...any) -> ...any): any
	local made = Instance.new("BindableFunction")
	made.OnInvoke = answer
	return made
end

function facts.cancelInvoking()
	local slow = bindable(function()
		task.wait(0.3)
	end)
	local thread = task.spawn(function()
		slow:Invoke()
	end)
	return outcome(pcall(task.cancel, thread))
end

function facts.invokeYields()
	local slow = bindable(function(value: number)
		task.wait()
		return value + 1
	end)
	return if slow:Invoke(1) == 2 then "waits for the answer" else "loses the answer"
end

function facts.invokeError()
	local broken = bindable(function()
		error("facts broke")
	end)
	local settled, ok, problem = false, false, nil :: any
	task.spawn(function()
		ok, problem = pcall(broken.Invoke, broken)
		settled = true
	end)
	local deadline = os.clock() + 1
	while not settled and os.clock() < deadline do
		task.wait()
	end
	if not settled then return "the caller waits forever" end
	return if ok then "the caller sees nothing" elseif string.find(tostring(problem), "facts broke", 1, true) then "the caller gets its text" else "the caller gets other text"
end

function facts.invokeMixedTable()
	local ok, shape = pcall(function(): string
		local got = bindable(function(value: any) return value end):Invoke({ 1, 2, x = 3 })
		return `list {if got[2] == 2 then "kept" else "lost"}, named {if got.x == 3 then "kept" else "lost"}`
	end)
	return if ok then shape else "refused"
end

function facts.jsonMixedTable()
	return encoded({ 1, 2, x = 3 })
end

function facts.jsonGap()
	return encoded({ [1] = 1, [3] = 3 })
end

function facts.jsonVector3()
	return encoded({ Vector3.new(1, 2, 3) })
end

function facts.jsonInfinity()
	return encoded({ math.huge })
end

function facts.jsonBadByte()
	local text = encoded({ "\255" })
	return if text == "refused" then text elseif utf8.len(text) then "becomes valid UTF-8" else "passes the byte on"
end

local function post(bytes: number): boolean
	return (pcall(HttpService.RequestAsync, HttpService, { Url = ARGS.url, Method = "POST", Body = string.rep("x", bytes) }))
end

function facts.httpBody1024KB()
	return outcome(post(1024 * 1024), "sent")
end

function facts.httpBodyOver1024KB()
	return outcome(post(1024 * 1024 + 1), "sent")
end

-- Ask this one in a client.
function facts.clientRequest()
	return outcome(post(1), "sent")
end

-- Ask in a test's server or a client, where Gizmo's own socket is one of them.
function facts.streamClients()
	local open = {}
	while #open < 10 do
		local ok, client = pcall(HttpService.CreateWebStreamClient, HttpService, Enum.WebStreamClientType.WebSocket, { Url = string.gsub(ARGS.url, "^http", "ws") })
		if not ok then break end
		table.insert(open, client)
	end
	for _, client in open do
		pcall(client.Close, client)
	end
	return `{#open + 1} at once`
end

-- Whether a script parented by running code has started by the next line. Only a playtest runs scripts.
function facts.scriptStart()
	local made: any = Instance.new("Script")
	made.Name = "GizmoFact"
	made.Source = 'script:SetAttribute("Ran", true)'
	made.Parent = game:GetService("ServerScriptService")
	local atOnce = made:GetAttribute("Ran") == true
	task.wait()
	task.wait()
	local later = made:GetAttribute("Ran") == true
	made:Destroy()
	return if atOnce then "at once" elseif later then "after its creator yields" else "never"
end

-- Ask this one in the game's VM.
function facts.gameWritesSource()
	return outcome((pcall(function()
		local made: any = Instance.new("ModuleScript")
		made.Source = "return 1"
	end)))
end

local answers = {}
for name, fact in facts do
	if ARGS.only and not table.find(ARGS.only, name) then continue end
	local ok, answer = pcall(fact)
	answers[name] = if ok then answer else `couldn't ask: {answer}`
end
return answers
