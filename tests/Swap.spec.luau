--!strict

local luau = require("@lune/luau")
local task = require("@lune/task")

local loadPlugin = require("./loadPlugin")

local Spec = {}

local Original = loadPlugin("Playtest/Original", { modules = { Source = loadPlugin("Exec/Source") } })
local Deadline = loadPlugin("Exec/Deadline")
local Scope = loadPlugin("Exec/Scope")

Spec["an original comes back exactly, whatever it holds"] = function()
	local awkward = {
		"return 1",
		"",
		"--[[ a ]] --[=[ b ]=] return '\r\n'",
		"local t = a[b[1]]\nreturn t]",
		"\n--[[TART_ORIGINAL\nnot it]]\nreturn 2\n",
	}
	for _, source in awkward do
		local carried = Original.Attach("return 'new'", source)
		assert(string.sub(carried, 1, 13) == "return 'new'\n")
		assert(Original.Read(carried) == source, carried)
	end
	assert(Original.Read("return 1") == nil)
	local carried, why = Original.Attach(string.rep("a", 150_000), string.rep("b", 60_000))
	assert(carried == nil and string.find(why, "150000", 1, true) and string.find(why, "60000", 1, true) and string.find(why, "199999", 1, true), why)
end

-- `links` is whether the test ever gets its copy of the place.
local function newWorld(links: boolean): any
	local tagged: { [any]: boolean } = {}
	local listeners: { any } = {}
	local fields: any = { Source = "return 'old'" }
	local state: any = { atStart = nil, atLink = nil, writable = true, starts = 0, writes = 0, listening = 0, tagged = tagged }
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
			state.writes += 1
			fields[key] = value
		end,
	}) :: any
	state.instance, state.fields = instance, fields

	local linking: any = { Connected = {
		Connect = function(_: any, listen: any): any
			table.insert(listeners, listen)
			state.listening += 1
			return { Disconnect = function()
				state.listening -= 1
			end }
		end,
	} }
	local studio: any = { EditModeActive = false }
	function studio.ExecutePlayModeAsync()
		state.atStart = fields.Source
		state.starts += 1
		if state.onStart then state.onStart() end
		if not links then
			task.wait(0.5)
			error("no licence")
		end
		task.wait(0.05)
		for _, listen in listeners do
			listen({ Type = "Test" })
		end
	end
	-- As long as the shortest there is, or it counts as one that never began.
	function studio.ExecuteMultiplayerTestAsync()
		studio.ExecutePlayModeAsync()
		task.wait(1)
	end
	local ended: string? = nil
	local isRunning = false
	local answers: { [string]: () -> (any, string?) } = {
		refresh = function(): any return {} end,
		start = function(): any
			state.whileQueued = fields.Source
			if state.queued then task.wait(state.queued) end
			ended, isRunning = nil, true
			return { id = "t" }
		end,
		status = function(): any return { running = if isRunning then "a test" else nil } end,
		stop = function(): any
			state.stopped, studio.EditModeActive = true, true
			while isRunning and not Deadline.Cancelled(Scope.Deadline()) do
				task.wait()
			end
			studio.EditModeActive, isRunning = false, false
			return {}
		end,
		await = function(): (any, string?)
			task.wait(0.3)
			while not links and not ended and not Deadline.Cancelled(Scope.Deadline()) do
				task.wait()
			end
			if Deadline.Cancelled(Scope.Deadline()) then return nil, "the call was cancelled" end
			state.atServer = state.atServer or fields.Source
			local reason = state.serverProblem or ended
			return { connected = reason == nil, reason = reason, player = 1 }
		end,
		-- Until the game can be played, which may take long.
		ready = function(): any
			state.whileLoading = fields.Source
			task.wait(state.loads or 0)
			return {}
		end,
	}
	local Session = loadPlugin("Playtest/Session", {
		modules = {
			Breakpoints = { ClearAll = function() end },
			Crashes = { Stop = function() end },
			Loans = { ReturnAll = function() end },
			Conditions = { Before = function(players: number, wanted: any)
				state.playedUnder = `{players} players, lag {wanted.lag}, {wanted.device}`
			end, After = function() end },
			Bridge = { SetTest = function() end, Test = function(action: string, params: any): (any, string?)
				if action == "ended" then
					ended, isRunning = params.reason, false
					return {}
				end
				return answers[action]()
			end },
		},
		globals = {
			Enum = { PluginConnectionTargetType = { Test = "Test" } },
			game = { GetService = function(_: any, name: string): any
				return if name == "PluginConnectionService" then linking else studio
			end },
		},
	})
	state.Session = Session
	-- Notes the Source as the undo history is told of the change, and as it is back.
	state.told = {}
	local function tell()
		table.insert(state.told, fields.Source)
	end
	state.Swap = loadPlugin("Playtest/Swap", {
		steps = { Passing = function(): any
			return { Made = tell, TakeBack = function(undo: () -> any): any
				local result = undo()
				tell()
				return result
			end }
		end },
		modules = { Edits = loadPlugin("Exec/Edits"), Original = Original, Session = Session },
		globals = {
			game = {
				GetService = function(_: any, name: string): any
					if name == "ScriptEditorService" and state.typed then
						return { GetEditorSource = function(): string
							return state.typed
						end }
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
	return state.Swap.Launch({ { instance = state.instance, source = "return 'new'" } }, {}).problem
end

Spec["the test starts on the replacement, and Studio has the original back before the server is up"] = function()
	local state = newWorld(true)
	assert(start(state) == nil)
	assert(string.sub(state.atStart, 1, 12) == "return 'new'", state.atStart)
	assert(state.atServer == "return 'old'", "the restore waited for the server")
	assert(state.fields.Source == "return 'old'" and next(state.tagged) == nil)
	assert(state.listening == 0, "it still listens for tests")
	assert(#state.told == 2 and string.find(state.told[1], "'new'", 1, true) and state.told[2] == "return 'old'", table.concat(state.told, " | "))
end

Spec["a test that takes another's place is played as that was, but for what it says itself"] = function()
	local state = newWorld(true)
	assert(state.Session.Launch({ players = 2, wanted = { lag = 330, device = "phone" } }).open)
	local launched = state.Swap.Launch({ { instance = state.instance, source = "return 'new'" } }, { wanted = { lag = 100 } })
	assert(launched.open and launched.restarted and launched.players == 2 and state.starts == 2, launched.problem)
	assert(state.playedUnder == "2 players, lag 100, phone", state.playedUnder)
	assert(string.find(state.atStart, "return 'new'", 1, true) and state.fields.Source == "return 'old'")
end

Spec["a run never takes the place of a running test, and neither does a script that can't be replaced"] = function()
	local state = newWorld(true)
	assert(state.Session.Launch({}).open)
	local new = { instance = state.instance, source = "return 'new'" }
	for expected, launched in {
		["already running (a test), and a run would leave none"] = state.Swap.Launch({ new }, {}, true),
		["is given twice"] = state.Swap.Launch({ new, new }, {}),
	} do
		assert(not launched.open and string.find(launched.problem, expected, 1, true), launched.problem)
	end
	assert(state.Session.IsRunning() and state.starts == 1 and state.writes == 0)
end

Spec["a replacement is in the place only once its test may start, however long others hold that up"] = function()
	local state = newWorld(true)
	state.queued = 8
	assert(start(state) == nil and state.whileQueued == "return 'old'" and string.find(state.atStart, "return 'new'", 1, true))

	state = newWorld(true)
	state.queued = 1
	task.delay(0.5, function()
		state.typed = "return 'old' -- half a thought"
	end)
	local problem = start(state)
	assert(problem and string.find(problem, "has edits in the script editor", 1, true) and state.writes == 0 and state.starts == 0, problem)
end

Spec["a test that never starts leaves the original"] = function()
	local state = newWorld(false)
	local problem = start(state)
	assert(problem and string.find(problem, "^Studio couldn't start the playtest: .*no licence"), problem)
	assert(state.fields.Source == "return 'old'" and next(state.tagged) == nil)
end

Spec["a cancelled start puts the original back and ends the test it started"] = function()
	for _, links in { true, false } do
		local state = newWorld(links)
		cancelledAfter(0.1)
		local problem = start(state)
		assert(problem and string.find(problem, "the call was cancelled", 1, true) and state.stopped, problem)
		assert(state.fields.Source == "return 'old'" and next(state.tagged) == nil)
	end
end

Spec["the original is back before the wait for the game, however long that is"] = function()
	local state = newWorld(true)
	state.loads = 8
	assert(start(state) == nil and state.whileLoading == "return 'old'")
end

Spec["only a cancelled call ends the playtest it started"] = function()
	local asked: { string } = {}
	local Session = loadPlugin("Playtest/Session", {
		modules = { Conditions = {}, Crashes = {}, Loans = {}, Breakpoints = { ClearAll = function() end }, Bridge = { Test = function(action: string): any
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

Spec["a plugin unloaded while the test starts puts the original back"] = function()
	local state = newWorld(false)
	local caller = task.spawn(function()
		Scope.Adopt(Scope.Root(Deadline.In(nil), 0))
		start(state)
	end)
	assert(state.starts == 1 and state.fields.Source ~= "return 'old'")
	task.cancel(caller)
	Scope.CleanAll()
	assert(state.fields.Source == "return 'old'" and next(state.tagged) == nil)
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

-- apply_fix over a file that syncs at once unless `syncs` is false. `source()` is what the file holds, and
-- `answers` replaces what a tool replies, by its name and the VM it ran in.
local function fixer(syncs: boolean?, onInvoke: (() -> ())?, answers: { [string]: any }?): any
	local source, stops = "return 1\n-- \"old\"", 0
	local calls: { any }, written: { string }, bases: { any } = {}, {}, {}
	local modules: any = {
			Path = {
				Names = function(): any return { "Shop" } end,
				ResolveScript = function(): any
					return {
						Name = "Shop",
						ClassName = "ModuleScript",
						GetFullName = function()
							return "Shop"
						end,
					}
				end,
			},
			Session = { Refresh = function() end, Stop = function(): string?
				stops += 1
				return nil
			end },
			Swap = {
				ReadSource = function(): string
					return if syncs == false then "return 1\n-- \"old\"" else source
				end,
				Launch = function(replacements: any): any
					assert(#replacements == 0, "something was put in the edit place")
					return { open = true }
				end,
			},
			Bridge = {
				Request = function(_: any, asked: any): (boolean, any)
					table.insert(bases, asked.base or false)
					local previous = source
					if asked.base and asked.base ~= source then return false, `Shop.luau was {if asked.isRestore then "edited meanwhile" else "different"}` end
					source = asked.source
					table.insert(written, source)
					return true, { file = "Shop.luau", previous = previous }
				end,
				Invoke = function(name: string, arguments: any): (boolean, any)
					table.insert(calls, arguments)
					if onInvoke then onInvoke() end
					local given = (answers or {})[`{name} {arguments.vm or ""}`]
					if given then return given[1], given[2] end
					local reply = if name == "get_logs" then "no log lines" else "returned: true"
					return true, { content = { { type = "text", text = reply } } }
				end,
			},
		}
	modules.Edits = loadPlugin("Exec/Edits")
	modules.Replacement = loadPlugin("Playtest/Replacement", { modules = modules })
	return {
		tool = loadPlugin("Tools/ApplyFix", { modules = modules }),
		bases = bases,
		calls = calls,
		source = function(): string return source end,
		edit = function(text: string) source = text end,
		written = written,
		stops = function(): number return stops end,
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
		assert(fix.source() == "return 1\n-- \"old\"")
		-- Before it starts one, a playtest that is up isn't its to end.
		assert(fix.stops() == if syncs then 1 else 0)
	end
end

Spec["apply_fix ended halfway, by an error or an unload, writes the old file back"] = function()
	local fix = fixer(nil, function()
		error("the bridge went away")
	end)
	local scope = Scope.Root(Deadline.In(nil), 0)
	Scope.Adopt(scope)
	assert(not pcall(fix.tool.Run, { script = "Shop", source = "return 2" }) and fix.source() == "return 2")
	Scope.Clean(scope)
	assert(fix.source() == "return 1\n-- \"old\"" and fix.stops() == 1)
end

Spec["apply_fix leaves the new file once it says it's applied"] = function()
	local fix = fixer()
	local scope = Scope.Root(Deadline.In(nil), 0)
	Scope.Adopt(scope)
	assert(not fix.tool.Run({ script = "Shop", source = "return 2" }).isError)
	Scope.Clean(scope)
	assert(fix.source() == "return 2" and fix.stops() == 0)
end

Spec["apply_fix writes edits over the file only if it is what they were made to"] = function()
	local fix = fixer()
	assert(not fix.tool.Run({ script = "Shop", edits = { { old = "return 1", new = "return 2" } } }).isError)
	assert(fix.source() == "return 2\n-- \"old\"" and fix.bases[1] == "return 1\n-- \"old\"")
	fix.tool.Run({ script = "Shop", source = "return 3" })
	assert(fix.bases[2] == false, "a whole Source replaces whatever is there")
end

Spec["apply_fix reads every error since its restart, however long the check took"] = function()
	local checked = false
	local fix = fixer(nil, function()
		if not checked then task.wait(2.1) end
		checked = true
	end)
	fix.tool.Run({ script = "Shop", source = "return 2", check = "return true" })
	local asked = fix.calls[#fix.calls]
	assert(asked.severity == "error" and asked.sinceSeconds >= 3 and asked.sinceSeconds < 10, tostring(asked.sinceSeconds))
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
			tart = { Make = function(_: any, props: any)
				made = props
			end },
			game = { GetService = function() end },
		},
	} :: any)()
	assert(made.Name == "__TART_Previous_Shop" and made.Source == "return 1\n-- \"old\"")
end

Spec["apply_fix puts the file back, stops the test and says why, whichever step fails"] = function()
	local refused = { content = { { type = "text", text = "no room" } }, isError = true }
	local cases: { [string]: { any } } = {
		["given the previous version: no room"] = { "run_luau plugin", { true, refused } },
		["given the previous version: gone"] = { "run_luau plugin", { false, "gone" } },
		["the check couldn't run: gone"] = { "run_luau game", { false, "gone" } },
		["the check didn't pass:\nno room"] = { "run_luau game", { true, refused } },
		["logged errors after the restart:\nno room"] = { "get_logs ", { true, refused } },
	}
	cases["the server's log couldn't be read: gone"] = { "get_logs ", { false, "gone" } }
	for expected, case in cases do
		local fix = fixer(nil, nil, { [case[1]] = case[2] })
		local reply = fix.tool.Run({ script = "Shop", source = "return 2", check = "return true" })
		assert(reply and reply.isError, `{expected}: no error`)
		local said = reply.content[1].text
		assert(string.find(said, expected, 1, true) and string.find(said, "^NOT applied"), said)
		assert(#fix.written == 2 and fix.source() == "return 1\n-- \"old\"" and fix.stops() == 1, expected)
	end
end

Spec["apply_fix that fails keeps what a person wrote in the file meanwhile, and says to look at it"] = function()
	local fix
	fix = fixer(nil, function() fix.edit("return 2 -- theirs") end, { ["run_luau game"] = { false, "gone" } })
	local said = fix.tool.Run({ script = "Shop", source = "return 2", check = "return true" }).content[1].text
	assert(fix.source() == "return 2 -- theirs" and fix.stops() == 1, fix.source())
	assert(string.find(said, "^NOT applied") and string.find(said, "the file is NOT back to what it was (Shop.luau was edited meanwhile) -- read Shop.luau before you change it", 1, true), said)
end

Spec["apply_fix doesn't vouch for lines the log let go of"] = function()
	local fix = fixer(nil, nil, { ["get_logs "] = { true, { content = { { type = "text", text = "no log lines matched; 40 older lines are no longer held" } } } } })
	local reply = fix.tool.Run({ script = "Shop", source = "return 2" })
	assert(not reply.isError and string.find(reply.content[1].text, "in the lines still held; 40 earlier ones are lost", 1, true), reply.content[1].text)
end

Spec["an original is found behind a replacement that holds one of its own"] = function()
	local inner = Original.Attach("return 1", "return 2") :: string
	assert(Original.Read(Original.Attach(`{inner}\nreturn 3`, "return 4") :: string) == "return 4")
end

Spec["a replacement whose end was edited is named, not taken for the original"] = function()
	local state = newWorld(true)
	state.fields.Source = `{Original.Attach("return 'new'", "return 'old'")}\n-- typed by hand`
	state.tagged[state.instance] = true
	local recovered, problem = state.Swap.Recover()
	assert(#recovered == 0 and problem and string.find(problem, "ServerScriptService.Shop still runs a replacement", 1, true), problem)
	assert(next(state.tagged) ~= nil, "nothing would find it again")
	assert(start(state) == problem and state.starts == 0)
end

Spec["a script with edits still in the editor isn't touched"] = function()
	local state = newWorld(true)
	state.typed = "return 'old' -- half a thought"
	local problem = start(state)
	assert(problem and string.find(problem, "Shop has edits in the script editor", 1, true), problem)
	assert(state.fields.Source == "return 'old'" and state.starts == 0 and next(state.tagged) == nil)

	state.fields.Source = "return 1\r\nreturn 2"
	state.typed = "return 1\nreturn 2"
	assert(start(state) == nil and state.fields.Source == "return 1\r\nreturn 2")
end

Spec["one script given twice is refused before anything is written"] = function()
	local state = newWorld(true)
	local twice = { { instance = state.instance, source = "return 'a'" }, { instance = state.instance, source = "return 'b'" } }
	local problem = state.Swap.Launch(twice, {}).problem
	assert(problem == "ServerScriptService.Shop is given twice", problem)
	assert(state.fields.Source == "return 'old'" and state.starts == 0 and next(state.tagged) == nil)
end

Spec["a second start leaves the first one's replacement alone"] = function()
	local state = newWorld(true)
	local first: any = false
	task.spawn(function()
		first = start(state)
	end)
	local held = state.fields.Source
	local second = start(state)
	assert(second and string.find(second, "another call is starting", 1, true), second)
	assert(state.fields.Source == held and state.starts == 1)
	while first == false do
		task.wait()
	end
	assert(first == nil and start(state) == nil)
end

Spec["when one script can't be replaced, none is and no test starts"] = function()
	local folder = { ClassName = "Folder", IsA = function(): boolean
		return false
	end, GetFullName = function(): string
		return "ServerScriptService.Stuff"
	end }
	local cases: { [string]: (any) -> { any } } = {
		["ServerScriptService.Stuff is a Folder, not a script"] = function(state)
			return { { instance = state.instance, source = "return 'new'" }, { instance = folder, source = "return 1" } }
		end,
		["Studio takes 199999 in one script's Source. Nothing was changed"] = function(state)
			local second = setmetatable({}, { __index = state.instance })
			return { { instance = state.instance, source = "return 'new'" }, { instance = second, source = string.rep("a", 199_990) } }
		end,
		["couldn't write ServerScriptService.Shop"] = function(state)
			state.writable = false
			return { { instance = state.instance, source = "return 'new'" } }
		end,
	}
	for expected, replacements in cases do
		local state = newWorld(true)
		local problem = state.Swap.Launch(replacements(state), {}).problem
		assert(problem and string.find(problem, expected, 1, true), `{expected}: {problem}`)
		assert(state.fields.Source == "return 'old'" and next(state.tagged) == nil and state.starts == 0, expected)
		assert(state.writes == 0, "a script was written before all were known to fit")
	end
end

Spec["an original Studio won't take back after the start is said"] = function()
	local state = newWorld(true)
	function state.onStart()
		state.writable = false
	end
	local problem = start(state)
	assert(problem and string.find(problem, "wouldn't take back the original Source of ServerScriptService.Shop", 1, true), problem)
	assert(next(state.tagged) ~= nil, "nothing would find it again")
end

Spec["a server that never comes up is said once the original is back"] = function()
	local state = newWorld(true)
	state.serverProblem = "it crashed"
	assert(start(state) == "the playtest started, but it crashed" and state.fields.Source == "return 'old'")
end

return Spec
