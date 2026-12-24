--!strict

-- What a rewritten script gets in front of its first statement: a function that takes the thing whose
-- callback is about to be set. For a RemoteFunction it returns a stand-in whose assignment puts a recorder
-- around the handler, and anything else comes straight back. Lib/Invokes.luau reads what it records.
--
-- It's text rather than a module, so the game never finds an extra instance and nothing has to replicate
-- first. It records nothing, instead of failing, when the game has locked or replaced _G.

local InvokeTap = {}

-- In _G, which every script in one VM shares. An Actor's VM has its own.
InvokeTap.HUB = "__GIZMO_Invokes"

-- Calls kept until something reads them.
InvokeTap.MAX_WAITING = 500

local SOURCE = [[
(function()
	local made, tap = pcall(function()
		local existing = rawget(_G, "HUB_NAME")
		if existing and existing.tap then return existing.tap end

		local hub = existing or { waiting = {}, missed = 0 }
		hub.handled = {}
		hub.open = {}

		local function copy(value, budget, depth)
			if type(value) ~= "table" then return value end
			if depth > 6 then return "<deeper tables not recorded>" end
			local out = {}
			for key, item in next, value do
				if budget.left <= 0 then
					out["..."] = "<the rest was not recorded>"
					break
				end
				budget.left -= 1
				out[key] = copy(item, budget, depth + 1)
			end
			return out
		end

		local function pack(...)
			local packed = table.pack(...)
			local budget = { left = 400 }
			for index = 1, packed.n do
				packed[index] = copy(packed[index], budget, 1)
			end
			return packed
		end

		local function begin(remote, name, ...)
			if not hub.sink and #hub.waiting >= MAX_WAITING then
				hub.missed += 1
				return nil
			end
			local call = { remote = remote, name = name, started = os.clock() }
			if name == "OnServerInvoke" then
				call.from = (...).Name
				call.args = pack(select(2, ...))
			else
				call.args = pack(...)
			end
			hub.open[call] = true
			return call
		end

		local function settle(call, ok, ...)
			call.duration = os.clock() - call.started
			hub.open[call] = nil
			if ok then
				call.results = pack(...)
			else
				call.failed = true
				call.error = copy((...), { left = 400 }, 1)
			end
			if hub.sink then
				task.defer(hub.sink, call)
			else
				table.insert(hub.waiting, call)
			end
		end

		local function finish(call, ok, ...)
			if call then pcall(settle, call, ok, ...) end
			if not ok then error((...), 0) end
			return ...
		end

		local function record(remote, name, handler)
			return function(...)
				local began, call = pcall(begin, remote, name, ...)
				if not began then call = nil end
				return finish(call, xpcall(handler, function(problem)
					if call then call.trace = debug.traceback() end
					return problem
				end, ...))
			end
		end

		local function count()
			local vms = game:GetService("SharedTableRegistry"):GetSharedTable("HUB_NAME")
			SharedTable.update(vms, "count", function(before) return (before or 0) + 1 end)
			hub.counted = true
		end

		hub.tap = function(target)
			if typeof(target) ~= "Instance" or not target:IsA("RemoteFunction") then return target end
			return setmetatable({}, { __newindex = function(_, name, value)
				local isHandler = type(value) == "function"
				local ok, problem = pcall(function()
					target[name] = if isHandler then record(target, name, value) else value
				end)
				if not ok then error(string.gsub(tostring(problem), "^.-:%d+: ", "", 1), 2) end
				hub.handled[target] = if isHandler then true else nil
				if not hub.counted then pcall(count) end
			end })
		end
		rawset(_G, "HUB_NAME", hub)
		return hub.tap
	end)
	return if made then tap else function(target) return target end
end)()]]

-- An expression on one line, so the script's own lines keep their numbers.
function InvokeTap.Expression(): string
	local filled: string = string.gsub(SOURCE, "HUB_NAME", InvokeTap.HUB)
	filled = string.gsub(filled, "MAX_WAITING", tostring(InvokeTap.MAX_WAITING))
	return (string.gsub(filled, "%s+", " "))
end

return InvokeTap
