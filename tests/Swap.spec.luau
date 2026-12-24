--!strict

local luau = require("@lune/luau")
local task = require("@lune/task")

local loadPlugin = require("./loadPlugin")

local Spec = {}

local Original = loadPlugin("Playtest/Original")
local Deadline = loadPlugin("Exec/Deadline")
local Scope = loadPlugin("Exec/Scope")

Spec["an original comes back exactly, whatever it holds"] = function()
	local awkward = {
		"return 1",
		"",
		"--[[ a ]] --[=[ b ]=] return '\r\n'",
		"local t = a[b[1]]\nreturn t]",
		"\n--[[GIZMO_ORIGINAL\nnot it]]\nreturn 2\n",
	}
	for _, source in awkward do
		local carried = Original.Attach("return 'new'", source)
		assert(string.sub(carried, 1, 13) == "return 'new'\n")
		assert(Original.Read(carried) == source, carried)
	end
	assert(Original.Read("return 1") == nil)
	assert(Original.Attach(string.rep("a", 150_000), string.rep("b", 60_000)) == nil)
end

-- `links` is whether the test ever gets its copy of the place.
local function newWorld(links: boolean): any
	local tagged: { [any]: boolean } = {}
	local listeners: { any } = {}
	local fields: any = { Source = "return 'old'" }
	local state: any = { atStart = nil, atLink = nil, writable = true, serverUp = false, tagged = tagged }
	local instance = setmetatable({}, {
		__index = function(_: any, key: string): any
			if key == "IsA" then
				return function()
					return true
				end
			end
			if key == "GetFullName" then
				return function()
					return "ServerScriptService.Shop"
				end
			end
			return fields[key]
		end,
		__newindex = function(_: any, key: string, value: any)
			assert(state.writable, "Team Create has this script")
			fields[key] = value
		end,
	}) :: any
	state.instance, state.fields = instance, fields

	local Session = {
		IsRunning = function(): boolean
			return false
		end,
		Start = function(): string?
			state.atStart = fields.Source
			if links then
				task.delay(0.05, function()
					for _, listen in listeners do
						listen({ Type = "Test" })
					end
				end)
			end
			return nil
		end,
		Await = function(): string?
			task.wait(0.3)
			if Deadline.Cancelled(Scope.Deadline()) then return "the call was cancelled" end
			state.atServer = state.atServer or fields.Source
			return if links then nil else "Studio couldn't start the playtest"
		end,
		EndIfCancelled = function()
			state.ended = state.ended or Deadline.Cancelled(Scope.Deadline())
		end,
	}
	state.Swap = loadPlugin("Playtest/Swap", {
		modules = { Original = Original, Session = Session },
		globals = {
			Enum = { PluginConnectionTargetType = { Test = "Test" } },
			game = {
				GetService = function(_: any, name: string): any
					if name == "PluginConnectionService" then
						return { Connected = {
							Connect = function(_: any, listen: any): any
								table.insert(listeners, listen)
								return { Disconnect = function() end }
							end,
						} }
					end
					return {
						AddTag = function(_: any, target: any)
							tagged[target] = true
						end,
						RemoveTag = function(_: any, target: any)
							tagged[target] = nil
						end,
						GetTagged = function(): { any }
							local list = {}
							for target in tagged do
								table.insert(list, target)
							end
							return list
						end,
					}
				end,
			},
		},
	})
	return state
end

-- Runs the rest of the test as a call that is cancelled after `seconds`.
local function cancelledAfter(seconds: number)
	local deadline = Deadline.In(nil)
	Scope.Adopt(Scope.Root(deadline, 0))
	task.delay(seconds, Deadline.Cancel, deadline)
end

local function start(state: any): string?
	return (state.Swap.Start({ { instance = state.instance, source = "return 'new'" } }, 1))
end

Spec["the test starts on the replacement, and Studio has the original back before the server is up"] = function()
	local state = newWorld(true)
	assert(start(state) == nil)
	assert(string.sub(state.atStart, 1, 12) == "return 'new'", state.atStart)
	assert(state.atServer == "return 'old'", "the restore waited for the server")
	assert(state.fields.Source == "return 'old'" and next(state.tagged) == nil)
end

Spec["a test that never starts leaves the original"] = function()
	local state = newWorld(false)
	assert(start(state) == "Studio couldn't start the playtest")
	assert(state.fields.Source == "return 'old'" and next(state.tagged) == nil)
end

Spec["a cancelled start puts the original back and ends the test it started"] = function()
	for _, links in { true, false } do
		local state = newWorld(links)
		cancelledAfter(0.1)
		local problem = start(state)
		assert(problem and string.find(problem, "the call was cancelled", 1, true) and state.ended, problem)
		assert(state.fields.Source == "return 'old'" and next(state.tagged) == nil)
	end
end

Spec["playtest and profile_scripts end a playtest whose caller has gone"] = function()
	local state: any = nil
	local Session = {
		IsRunning = function(): boolean return false end,
		Start = function() end,
		Await = function(): string return "the call was cancelled" end,
		EndIfCancelled = function() state.ended = true end,
	}
	local modules: any = { Session = Session, Bridge = {}, Env = {}, Marker = {}, Profile = {} }
	local globals = { game = { GetService = function(): any return { IsEdit = function(): boolean return true end } end } }
	for name, arguments in { Playtest = { action = "start" }, ProfileScripts = { observe = {} } } :: any do
		state = {}
		local reply = loadPlugin(`Tools/{name}`, { modules = modules, globals = globals }).Run(arguments)
		assert(reply.isError and state.ended, name)
	end
end

Spec["only a cancelled call ends the playtest it started"] = function()
	local asked: { string } = {}
	local Session = loadPlugin("Playtest/Session", {
		modules = { Bridge = { Test = function(action: string): any
			table.insert(asked, action)
			return {}
		end } },
	})
	local deadline = Deadline.In(0)
	Scope.Adopt(Scope.Root(deadline, 0))
	Session.EndIfCancelled()
	assert(#asked == 0, "running out of time isn't a cancel")
	Deadline.Cancel(deadline)
	Session.EndIfCancelled()
	assert(asked[1] == "stop")
end

Spec["what a crash left is put back by the next plugin that loads"] = function()
	local state = newWorld(true)
	state.fields.Source = Original.Attach("return 'new'", "return 'old'")
	state.tagged[state.instance] = true
	local recovered = state.Swap.Recover()
	assert(recovered[1] == "ServerScriptService.Shop" and state.fields.Source == "return 'old'")
	assert(next(state.tagged) == nil and #state.Swap.Recover() == 0)
end

Spec["an original that can't be put back is said, and tried again next time"] = function()
	local state = newWorld(true)
	state.fields.Source = Original.Attach("return 'new'", "return 'old'")
	state.tagged[state.instance] = true
	state.writable = false
	local _, problem = state.Swap.Recover()
	assert(problem and string.find(problem, "ServerScriptService.Shop", 1, true))
	state.writable = true
	assert(#state.Swap.Recover() == 1)
end

-- apply_fix over a file that syncs at once unless `syncs` is false. `source()` is what the file holds.
local function fixer(syncs: boolean?, onInvoke: (() -> ())?): any
	local source, stopped = "return 1\n-- \"old\"", false
	local calls: { any } = {}
	local ApplyFix = loadPlugin("Tools/ApplyFix", {
		modules = {
			Path = {
				Resolve = function(): any
					return {
						Name = "Shop",
						ClassName = "ModuleScript",
						GetFullName = function()
							return "Shop"
						end,
					}
				end,
			},
			Session = { Stop = function(): string?
				stopped = true
				return nil
			end },
			Swap = {
				ReadSource = function(): string
					return if syncs == false then "return 1\n-- \"old\"" else source
				end,
				Start = function(_: any, _: any, extra: any)
					assert(extra == nil, "something was put in the edit place")
				end,
			},
			Bridge = {
				Request = function(_: any, asked: any): (boolean, any)
					local previous = source
					source = asked.source
					return true, { file = "Shop.luau", previous = previous }
				end,
				Invoke = function(name: string, arguments: any): (boolean, any)
					table.insert(calls, arguments)
					if onInvoke then onInvoke() end
					local reply = if name == "get_logs" then "no log lines" else "returned: true"
					return true, { content = { { type = "text", text = reply } } }
				end,
			},
		},
	})
	return {
		tool = ApplyFix,
		calls = calls,
		source = function(): string return source end,
		stopped = function(): boolean return stopped end,
	}
end

Spec["apply_fix cancelled while it waits or checks writes the old file back"] = function()
	for _, syncs in { true, false } do
		local fix = fixer(syncs, function()
			Deadline.Cancel(Scope.Deadline())
		end)
		cancelledAfter(if syncs then 60 else 0.1)
		local reply = fix.tool.Run({ script = "Shop", source = "return 2" })
		assert(reply.isError and string.find(reply.content[1].text, "the call was cancelled", 1, true), reply.content[1].text)
		assert(fix.source() == "return 1\n-- \"old\"" and fix.stopped())
	end
end

Spec["apply_fix gives the previous version to the test, never to the edit place"] = function()
	local fix = fixer()
	local calls = fix.calls
	local reply = fix.tool.Run({ script = "Shop", source = "return 2", check = "return true" })
	assert(not reply.isError, reply.content[1].text)
	assert(calls[1].context == "server" and calls[1].vm == "plugin" and calls[2].code == "return true")
	local made: any = nil
	luau.load(calls[1].code, {
		environment = {
			gizmo = { Make = function(_: any, props: any)
				made = props
			end },
			game = { GetService = function() end },
		},
	} :: any)()
	assert(made.Name == "__GIZMO_Previous_Shop" and made.Source == "return 1\n-- \"old\"")
end

return Spec
