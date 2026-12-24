--!strict
--!optimize 2

-- Routes one decoded message from the server. Everything here is guarded: an error thrown out
-- of the socket's MessageReceived callback kills the callback, not the socket, and the server
-- then sits waiting until the call times out. A crash has to become an isError reply instead.
--
-- It also remembers the last calls and what they answered. Only the side that ran a call knows whether it
-- ran, so after a dropped connection the server sends it again, and it gets its first answer.

local Deadline = require(script.Parent.Parent.Exec.Deadline)
local Registry = require(script.Parent.Registry)

local Dispatch = {}

-- Returns false plus the reason when the message can't be sent, then its size in bytes unless no connection could
-- take it. `lost` hears of one that failed on its way.
type Send = (message: { [string]: any }, lost: ((reason: string) -> ...any)?) -> (boolean, string?, number?)

-- What a tool gets beside its arguments. When the call is cancelled the deadline is moved to now, so whatever
-- keeps to it stops by itself and still cleans up.
export type Call = { deadline: Deadline.Deadline }

type Known = { name: string, state: "running" | "finished" | "unkept", result: any?, deadline: Deadline.Deadline }

local REMEMBERED = 50
-- Together with REMEMBERED, the most memory this takes is a few MB.
local KEPT_BYTES = 64 * 1024

local function textResult(text: string, isError: boolean?): { [string]: any }
	local result: { [string]: any } = { content = { { type = "text", text = text } } }
	if isError then
		result.isError = true
	end
	return result
end

-- How deep the tool on this thread already is. A tool calling another tool passes the count on so
-- the server can tell a chain from a loop. Weak keys so a finished call isn't held alive.
local depthByThread: { [thread]: number } = setmetatable({}, { __mode = "k" }) :: any

function Dispatch.CurrentDepth(): number
	return depthByThread[coroutine.running()] or 0
end

local known: { [string]: Known } = {}
local order: { string } = {}
-- By process, the newest call number that arrived and the newest that has since been forgotten.
local arrived: { [string]: number } = {}
local forgotten: { [string]: number } = {}

local function numbered(id: any): (string?, number)
	local process, number = string.match(tostring(id), "^(.-)%-(%d+)$")
	return process, tonumber(number) or 0
end

-- `here` when the server knows this is the DataModel it was sent to, so all it doesn't know is what it forgot. Otherwise
-- another one may have had it, unless this one has since heard from that process: there is one at a time in each place.
local function neverArrived(id: any, here: boolean): boolean
	local process, number = numbered(id)
	if not process then return false end
	if here then return number > (forgotten[process] or 0) end
	return arrived[process] ~= nil and number > arrived[process]
end

local function remember(id: any, name: string, deadline: Deadline.Deadline): Known
	local call: Known = { name = name, state = "running", deadline = deadline }
	-- An older server counts from 1 on every connection, so its numbers don't name a call.
	if type(id) ~= "string" then return call end
	known[id] = call
	local process, number = numbered(id)
	if process then
		arrived[process] = math.max(arrived[process] or 0, number)
	end
	table.insert(order, id)
	if #order > REMEMBERED then
		for index, old in order do
			if known[old].state == "running" then continue end
			table.remove(order, index)
			known[old] = nil
			local from, forgot = numbered(old)
			if from then
				forgotten[from] = math.max(forgotten[from] or 0, forgot)
			end
			break
		end
	end
	return call
end

local function answer(send: Send, id: any, call: Known, name: string, result: any)
	-- True when this reached the connection, which it can when the answer itself was refused.
	local function explain(reason: string): boolean
		local why = textResult(`{name} ran, but its result couldn't be sent: {reason}`, true)
		local sent = send({ jsonrpc = "2.0", id = id, result = why })
		if sent then
			call.state, call.result = "finished", why
		end
		return sent
	end

	local sent, failure, bytes = send({ jsonrpc = "2.0", id = id, result = result }, explain)
	-- Kept even once sent, because a dying connection takes a message without a word.
	local kept = bytes ~= nil and (bytes <= KEPT_BYTES or not sent)
	call.state = if kept then "finished" else "unkept"
	call.result = if kept then result else nil
	if not sent then
		explain(failure :: string)
	end
end

local function runTool(send: Send, id: any, call: Known, name: string, arguments: any)
	depthByThread[coroutine.running()] = if type(arguments) == "table" and type(arguments.__depth) == "number"
		then arguments.__depth
		else 0

	if Deadline.Passed(call.deadline) then
		answer(send, id, call, name, textResult(`{name} was cancelled, or out of time, before it started. Code did not run.`, true))
		return
	end
	local tool = Registry.byName[name]
	if not tool then
		answer(send, id, call, name, textResult(`no tool named "{name}"`, true))
		return
	end

	local ok, returned = pcall(tool.Run, arguments or {}, { deadline = call.deadline } :: Call)
	if not ok then
		answer(send, id, call, name, textResult(`{name} errored: {returned}`, true))
		return
	end

	-- A non-table result rides the server's documented shorthand; a table goes through untouched
	-- and the server coerces it. Encoding can still fail -- a tool returning an Instance, say --
	-- and Claude would otherwise just see the call time out.
	answer(send, id, call, name, if type(returned) == "table" then returned else textResult(tostring(returned or "done")))
end

local function start(send: Send, id: any, params: any)
	local before: Known? = known[id]
	if before then
		-- Asked again after a dropped connection. One still running answers when it's done.
		if before.state == "finished" then
			answer(send, id, before, before.name, before.result)
		elseif before.state == "unkept" then
			send({ jsonrpc = "2.0", id = id, result = textResult(`{before.name} ran to its end, but its answer was too large to keep while the connection was down. Don't repeat it to find out whether it ran`, true) })
		end
		return
	end
	if params.again and not neverArrived(id, params.again == "here") then
		local why = `the connection to Studio dropped before {params.name} answered, and Studio no longer knows that call, `
			.. "so it may or may not have run. Check before repeating it"
		send({ jsonrpc = "2.0", id = id, result = textResult(why, true) })
		return
	end
	local remaining = params.remainingMs
	local call = remember(id, params.name, Deadline.In(if type(remaining) == "number" then remaining / 1000 else nil))
	-- Deferred, so a cancel that arrived right behind it is heard first.
	task.defer(runTool, send, id, call, params.name, params.arguments)
end

function Dispatch.Handle(send: Send, message: { [string]: any })
	if message.method == "tool/call" then
		start(send, message.id, message.params or {})
		return
	end

	if message.method == "tool/cancel" then
		local id: any = (message.params or {}).id
		local call: Known? = known[id]
		if call and call.state == "running" then
			call.deadline.endsAt = os.clock()
		else
			-- Its answer may have been lost, and the server counts a cancelled call as running until it hears otherwise.
			send({ jsonrpc = "2.0", method = "tool/ended", params = { id = id } })
		end
		return
	end

	if message.error then
		warn(`[Gizmo] server refused request {message.id}: {message.error.message}`)
	end
end

return Dispatch
