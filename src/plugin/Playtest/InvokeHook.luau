--!strict

-- The code a logpoint runs inside the game to see RemoteFunction calls. Nothing of Gizmo's is loaded that
-- early, so every message carries the whole hub, and whichever runs first installs it in the VM's _G.
-- Lib/Invokes.luau reads the hub once Gizmo is up.
--
-- A message can't stop the line it's on from running, sees the line's variables but not its function, and
-- must not raise: the line it leaves in the log is always `Buffer.OWN`, which Log/Buffer drops.

local Buffer = require(script.Parent.Parent.Log.Buffer)

local InvokeHook = {}

InvokeHook.HUB = "__GIZMO_Invokes"
-- What a message calls it, which no script's own variable is called.
InvokeHook.LOCAL = "__gizmo"

-- What the hub uses. A script that declares one of these where a logpoint sits would hand it its own.
InvokeHook.GLOBALS = {
	"_G", "error", "getmetatable", "next", "os", "pcall", "rawget", "rawset", "select", "table", "task", "type", "typeof", "xpcall", "debug", "string",
}

-- s: which remote an assignment sets, that it's the latest one, and whether its calls will be seen. w: the same for a handler with a name,
-- which gets a wrapper once the line has run. b: a call reached an inline handler. r and e: it returns.
local HUB = [[
(function()
	local h = { calls = {}, total = 0, remotes = {}, covered = {}, latest = {}, open = {}, unseen = {} }
	local function keep(...)
		local copies = {}
		local function copy(value)
			if type(value) ~= "table" then return value end
			if copies[value] then return copies[value] end
			local out = {}
			copies[value] = out
			for key, item in next, value do out[key] = copy(item) end
			return out
		end
		return copy(table.pack(...))
	end
	local function tell(call)
		if not h.sink or call.telling then return end
		call.telling = true
		task.defer(function()
			call.telling = nil
			h.sink(call)
		end)
	end
	local function began(call, name, ...)
		call.name = name
		call.started = os.clock()
		if name == "OnServerInvoke" then
			local player = ...
			call.from = if typeof(player) == "Instance" then player.Name else nil
			call.args = keep(select(2, ...))
		else
			call.args = keep(...)
		end
		if h.sink then
			tell(call)
		else
			h.total += 1
			h.calls[(h.total - 1) % 500 + 1] = call
		end
		return call
	end
	local function ended(call)
		call.ended = true
		tell(call)
	end
	local function settle(call, ok, ...)
		call.duration = os.clock() - call.started
		if ok then
			call.results = keep(...)
		else
			call.failed = true
			call.error = keep((...))[1]
		end
		ended(call)
	end
	local function finish(call, ok, ...)
		if call then pcall(settle, call, ok, ...) end
		if not ok then error((...), 0) end
		return ...
	end
	function h.s(id, name, remote, token, covered)
		if typeof(remote) ~= "Instance" then return end
		h.covered[remote] = covered
		h.remotes[id] = h.remotes[id] or {}
		h.remotes[id][remote] = true
		h.latest[remote] = h.latest[remote] or {}
		h.latest[remote][name] = token
	end
	function h.w(id, name, label, remote, handler)
		local token = {}
		h.s(id, name, remote, token)
		if typeof(remote) == "table" then return end
		if type(handler) ~= "function" or typeof(remote) ~= "Instance" then
			h.unseen[label] = true
			return
		end
		task.defer(function()
			if h.latest[remote][name] ~= token then return end
			pcall(function()
				remote[name] = function(...)
					local ok, call = pcall(began, { remote = remote, why = "no reply yet" }, name, ...)
					if not ok then call = nil end
					return finish(call, xpcall(handler, function(problem)
						if call then call.trace = debug.traceback() end
						return problem
					end, ...))
				end
				h.covered[remote] = true
			end)
		end)
	end
	function h.b(id, name, label, why, marked, seen, ...)
		local call = { remote = label, why = why, partial = false }
		local count = 0
		for remote in next, h.remotes[id] or {} do
			count += 1
			call.remote = remote
		end
		if count > 1 then call.remote = label end
		local skip = if name == "OnServerInvoke" then 1 else 0
		call.hidden = {}
		for index = skip + 1, #seen do
			if string.sub(seen, index, index) == "?" and (select(index, ...)) == nil then
				call.hidden[index - skip] = true
				call.partial = true
			end
		end
		if string.sub(seen, -1) == "+" then call.partial = true end
		began(call, name, ...)
		if marked then
			local open = h.open[id] or { hits = 0 }
			h.open[id] = open
			table.insert(open, call)
			if #open > 100 then
				table.remove(open, 1)
				open.lost = true
			end
		end
	end
	local function leaves(id, why, ...)
		local open = h.open[id]
		if not open or #open == 0 then return end
		open.hits += 1
		local call = open[#open]
		if #open == 1 and not open.lost then
			call.duration = os.clock() - call.started
			if why then call.why = why else call.results = keep(...) end
			ended(call)
		elseif why == nil then
			call.maybe = keep(...)
			call.among = #open
			ended(call)
		end
		if open.hits >= #open and not open.lost then h.open[id] = nil end
	end
	function h.e(id, why)
		leaves(id, why)
	end
	function h.g(from, key)
		if type(from) == "table" then
			local value = rawget(from, key)
			if value == nil and getmetatable(from) ~= nil then h.behind = true end
			return value
		end
		return from[key]
	end
	function h.r(id, seen, ...)
		local why = if h.behind then "it returns something behind a metatable" else nil
		h.behind = nil
		for index = 1, #seen do
			if string.sub(seen, index, index) == "?" and (select(index, ...)) == nil then
				why = why or "a variable it returns is nil or out of the debugger's sight"
			end
		end
		leaves(id, why, ...)
	end
	return h
end)()]]
local INSTALL = string.gsub(HUB, "%s+", " ")

-- Several statements of a line go in one message, because a line has one breakpoint.
function InvokeHook.Message(snippets: { string }): string
	local body: { string } = {}
	for _, snippet in snippets do
		table.insert(body, `pcall(function() {snippet} end)`)
	end
	local name, hub = InvokeHook.LOCAL, InvokeHook.HUB
	return `(function() pcall(function() local {name} = rawget(_G, "{hub}") if not {name} then {name} = {INSTALL} rawset(_G, "{hub}", {name}) end `
		.. `{table.concat(body, " ")} end) return "{Buffer.OWN}" end)()`
end

return InvokeHook
