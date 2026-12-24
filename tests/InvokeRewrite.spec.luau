--!strict

-- Every rewrite here is compiled by Luau and run, so a form counts as handled only when a call through it
-- is recorded and the script does what it did before.

local fs = require("@lune/fs")
local luau = require("@lune/luau")
local task = require("@lune/task")

local Game = require("./invokeGame")

local Spec = {}

local PLAYER = { Name = "Ada" }

local function newlines(text: string): number
	return select(2, string.gsub(text, "\n", ""))
end

local function rewritten(source: string): any
	local result = Game.rewrite.Rewrite(source)
	if result.source then
		luau.compile(result.source)
		assert(newlines(result.source) == newlines(source), `lines moved in: {source}`)
	end
	return result
end

local function calls(vm: any): { any }
	local found: { any } = {}
	vm.invokes().Connect(function(remote: any, direction: string, from: string?, args: any, outcome: any)
		table.insert(found, { remote = remote.Name, direction = direction, from = from, args = args, outcome = outcome })
	end)
	return found
end

-- `r` is a RemoteFunction and `h` answers with its argument doubled.
local function check(source: string, callback: string?): any
	local remote = Game.remote("Buy")
	local vm = Game.vm()
	local result = rewritten(source)
	assert(result.source, `left alone: {source}`)
	local holder: any = { r = remote, list = { ["c"] = remote }, fetch = function(): any
		return remote
	end }
	holder.get = function(): any
		return holder
	end
	vm.run(result.source, { r = remote, a = holder, h = function(_: any, amount: number): number
		return amount * 2
	end, f = function(): any
		return remote
	end })
	local name = callback or "OnServerInvoke"
	local handler = remote.callbacks[name]
	assert(handler, `no handler was set by: {source}`)
	local answer = if name == "OnServerInvoke" then handler(PLAYER, 21) else handler(nil, 21)
	assert(answer == 42, `{source} answered {answer}`)
	local seen = calls(vm)
	assert(#seen == 1 and seen[1].outcome.results[1] == 42, `not recorded: {source}`)
	return seen[1]
end

local FORMS: { [string]: string } = {
	name = "r.OnServerInvoke = h",
	["cast in brackets"] = "(r :: any).OnServerInvoke = h",
	["cast after a statement"] = "local x = 1\n;(r :: any).OnServerInvoke = h",
	["cast after a block"] = "do end (r :: any).OnServerInvoke = h",
	["cast on the line after a value"] = "type T = number\n(r :: any).OnServerInvoke = h",
	["path with index and method"] = 'a.list["c"].OnServerInvoke = h',
	["index, then a method call"] = 'local q = { ["c"] = a } q["c"]:fetch().OnServerInvoke = h',
	["chained calls over lines"] = "a\n\t:get() -- first\n\t:get()\n\t:fetch()\n\t.OnServerInvoke = h",
	["string and table call arguments"] = 'f"x".OnServerInvoke = h f{ 1 }.OnServerInvoke = h',
	["string index"] = 'r["OnServerInvoke"] = h',
	["long string index"] = "r[ [[OnServerInvoke]] ] = h",
	["function statement"] = "function a.r.OnServerInvoke(player, amount: number): number\n\treturn h(player, amount)\nend",
	["function statement over lines"] = "function a\n\t.r\n\t.OnServerInvoke(player, amount)\n\treturn h(player, amount)\nend",
	["method statement"] = "function r:OnServerInvoke(amount)\n\treturn h(self, amount)\nend",
	["attributed function"] = "local x = 1\n@native\nfunction r.OnServerInvoke(player, amount) return h(player, amount) end",
	["first in a list"] = "local x r.OnServerInvoke, x = h, 1 assert(x == 1)",
	["last in a list"] = "local x, y a.z, x, r.OnServerInvoke = 1, 2, h assert(x == 2 and a.z == 1)",
	["inside a function in a call"] = "pcall(function() r.OnServerInvoke = h end)",
	["inside an interpolated string"] = "local s = `{(function() r.OnServerInvoke = h return `}` end)()}` assert(s == '}')",
	["after a nested backtick"] = "local s = `{`\"`}` r.OnServerInvoke = h",
	["after an escaped hole"] = "local s = `\\{` r.OnServerInvoke = h",
	["after comments and long strings"] = "--[==[ r.OnServerInvoke = 1 ]] ]==] local s = [=[ ]] ]=] -- '\nr.OnServerInvoke = h",
	["after a unicode escape"] = "local s = `\\u{48}{1}` r.OnServerInvoke = h",
	["after nested generics"] = "type A<T> = { T } type B = A<A<number>>\nr.OnServerInvoke = h",
	["hot comments stay first"] = "--!strict\n--!native\nr.OnServerInvoke = h",
	["a script that starts with a bracket"] = "(function() end)() r.OnServerInvoke = h",
	["set to nil, then again"] = "r.OnServerInvoke = nil r.OnServerInvoke = h",
}
for form, source in FORMS do
	Spec[`records a handler set by: {form}`] = function()
		local call = check(source)
		assert(call.from == "Ada" and call.args.n == 1 and call.args[1] == 21 and call.direction == "client to server")
	end
end

Spec["records OnClientInvoke, whose arguments have no player"] = function()
	local call = check("r.OnClientInvoke = h", "OnClientInvoke")
	assert(call.from == nil and call.args.n == 2 and call.args[1] == nil and call.args[2] == 21)
	assert(call.direction == "server to client")
end

local LEFT: { [string]: string } = {
	["table field"] = "return { OnServerInvoke = h }",
	["name in a variable"] = 'local key = "OnServerInvoke" r[key] = h',
	["explicit type arguments"] = "f<<number>>(r).OnServerInvoke = h",
	["type alias, then a bracket"] = "type A = B (r).OnServerInvoke = h",
	["unfinished source"] = "r.OnServerInvoke = function() return 'x",
}
for form, source in LEFT do
	Spec[`leaves alone and names: {form}`] = function()
		local result = Game.rewrite.Rewrite(source)
		assert(result.source == nil and #result.skipped == 1, `{result.source} {#result.skipped}`)
	end
end

Spec["reads, comments, type names and other tables aren't handlers"] = function()
	for _, source in {
		"local x = r.OnServerInvoke",
		"return r.OnServerInvoke, 1",
		"r.OnServerInvoke(1)",
		"-- r.OnServerInvoke = h",
		"local s = 'r.OnServerInvoke = h'",
		"type T = { OnServerInvoke: () -> () }",
		"if r.OnServerInvoke == h then end",
	} do
		local result = Game.rewrite.Rewrite(source)
		assert(result.source == nil and #result.skipped == 0, source)
	end
end

local function install(handler: any): (any, any, any)
	local remote = Game.remote("Buy")
	local vm = Game.vm()
	vm.run(rewritten("r.OnServerInvoke = h").source, { r = remote, h = handler })
	return remote.callbacks.OnServerInvoke, vm, remote
end

Spec["nils survive both ways, trailing ones too"] = function()
	local received = 0
	local handler, vm = install(function(...: any): ...any
		received = select("#", ...)
		return nil, 1, nil, nil
	end)
	local answer = table.pack(handler(PLAYER, nil, "x", nil, nil))
	assert(received == 5 and answer.n == 4 and answer[2] == 1)
	local call = calls(vm)[1]
	assert(call.args.n == 4 and call.args[2] == "x" and call.outcome.results.n == 4)
end

Spec["an error reaches the caller as it was, and is recorded with its stack"] = function()
	local thrown: any = { code = 5 }
	local handler, vm = install(function(_: any, kind: string)
		if kind == "table" then error(thrown) end
		if kind == "nil" then error(nil) end
		error("no money")
	end)
	local bare = select(2, pcall(function()
		error("no money")
	end))
	local _, text = pcall(handler, PLAYER, "text")
	assert(string.match(text, "no money$") and string.match(bare, "no money$") and not string.find(text, "Shop", 1, true), text)
	assert(select(2, pcall(handler, PLAYER, "table")) == thrown)
	local ok, nothing = pcall(handler, PLAYER, "nil")
	assert(not ok and nothing == nil)
	local seen = calls(vm)
	assert(seen[1].outcome.error == text and seen[1].outcome.trace and seen[1].outcome.results == nil)
	assert(seen[2].outcome.error.code == 5 and seen[3].outcome.error == "nil")
end

Spec["yields only when the handler does, and times it"] = function()
	local handler, vm = install(function(_: any, wait: boolean): string
		if wait then task.wait(0.05) end
		return "done"
	end)
	local finished = false
	task.spawn(function()
		handler(PLAYER, false)
		finished = true
	end)
	assert(finished, "a handler that doesn't yield did")

	local late: any = nil
	task.spawn(function()
		late = handler(PLAYER, true)
	end)
	assert(late == nil)
	assert(string.find(vm.invokes().Notes(), "no reply yet: Buy from Ada", 1, true))
	task.wait(0.1)
	assert(late == "done" and vm.invokes().Notes() == nil)
	local seen = calls(vm)
	assert(#seen == 2 and seen[2].outcome.duration >= 0.04)
end

Spec["a record holds what was sent, not what the handler made of it"] = function()
	local sent: any = { count = 1, items = { "a" } }
	sent.self = sent
	local handler, vm = install(function(_: any, order: any): any
		order.count = 2
		order.items[1] = "b"
		return setmetatable({}, { __iter = function()
			error("game code ran")
		end })
	end)
	handler(PLAYER, sent)
	local call = calls(vm)[1]
	assert(call.args[1].count == 1 and call.args[1].items[1] == "a" and call.outcome.results.n == 1)

	local big = table.create(1000, 1)
	handler(PLAYER, { items = {}, list = big })
	assert(#big == 1000)
end

Spec["setting nil clears the callback, and what isn't a RemoteFunction is untouched"] = function()
	local remote, folder, mock = Game.remote("Buy"), Game.remote("Folder", "Folder"), {} :: any
	local vm = Game.vm()
	local handler = function() end
	local source = rewritten("local x = 1\nt.OnServerInvoke = h").source
	vm.run(source, { t = remote, h = handler })
	assert(remote.callbacks.OnServerInvoke ~= nil and vm.invokes().Covers(remote))
	vm.run(source, { t = remote, h = nil })
	assert(remote.callbacks.OnServerInvoke == nil and not vm.invokes().Covers(remote))
	vm.run(source, { t = mock, h = handler })
	assert(mock.OnServerInvoke == handler)
	for _, target in { folder, false } :: { any } do
		local _, before = pcall(vm.run, "local x = 1\nt.OnServerInvoke = h", { t = target, h = handler })
		local _, after = pcall(vm.run, source, { t = target, h = handler })
		assert(after == before, `{before} became {after}`)
	end
end

Spec["a callback the engine refuses fails on the script's own line"] = function()
	local remote = Game.remote("Buy")
	rawset(remote, "isServer", true)
	local _, problem = pcall(Game.vm().run, rewritten("local x = 1\n\nr.OnClientInvoke = print").source, { r = remote })
	assert(string.find(problem, ":3: ", 1, true) and string.find(problem, "OnClientInvoke can't be set on Buy", 1, true), problem)
end

Spec["a function statement keeps its name for the profiler and stack traces"] = function()
	local remote = Game.remote("Buy")
	local name = ""
	Game.vm().run(rewritten("function r.OnServerInvoke()\n\tsee(debug.info(1, 'n'), debug.info(1, 'l'))\nend").source, {
		r = remote,
		see = function(found: string, line: number)
			name = `{found} {line}`
		end,
	})
	remote.callbacks.OnServerInvoke(PLAYER)
	assert(name == "OnServerInvoke 2", name)
end

Spec["a locked _G costs the recording, not the game"] = function()
	local remote = Game.remote("Buy")
	local vm = Game.vm()
	vm.run(rewritten("r.OnServerInvoke = h").source, { r = remote, _G = table.freeze({}), h = function(): number
		return 7
	end })
	assert(remote.callbacks.OnServerInvoke(PLAYER) == 7)
end

Spec["calls past the buffer are counted, and a reader hears each new call"] = function()
	local handler, vm = install(function() end)
	for _ = 1, 510 do
		handler(PLAYER)
	end
	local invokes = vm.invokes()
	assert(string.find(invokes.Notes(), "^10 RemoteFunction"), invokes.Notes())
	local count = 0
	invokes.Connect(function()
		count += 1
	end)
	handler(PLAYER)
	task.wait()
	assert(count == 501, tostring(count))
end

Spec["handlers set in an Actor's VM are reported"] = function()
	local shared = {}
	local main, actor = Game.vm(shared), Game.vm(shared)
	local source = rewritten("r.OnServerInvoke = print").source
	main.run(source, { r = Game.remote("Buy") })
	assert(main.invokes().Notes() == nil)
	actor.run(source, { r = Game.remote("Sell") })
	assert(string.find(main.invokes().Notes(), "^1 Actor VM"))
end

Spec["a site says what is set, on what, and where its statement starts"] = function()
	local source = "local x = 1\nx, a.r --[[ c ]] .OnServerInvoke = 1, h\n@native\nfunction a -- d\n\t.r.OnClientInvoke() end"
	local found = Game.sites.Find(source)
	local first, second = found.sites[1], found.sites[2]
	assert(#found.sites == 2 and first.line == 2 and first.target == "a.r" and not first.declared and first.callback == "OnServerInvoke")
	assert(string.sub(source, first.statement, first.statement + 1) == "x,")
	assert(second.line == 5 and second.target == "a.r" and second.declared and string.sub(source, second.statement, second.statement) == "@")
end

Spec["compiler comments stay above the added code"] = function()
	local source = rewritten("--!strict\n--!native\nr.OnServerInvoke = h").source
	assert(string.find(source, "^%-%-!strict\n%-%-!native\nlocal "), string.sub(source, 1, 60))
end

Spec["a unicode escape in an interpolated string isn't a hole"] = function()
	assert(#Game.lexer.Lex("`\\u{48}`").tokens == 1 and #Game.lexer.Lex("`{48}`").tokens == 3)
end

Spec["the plugin's own files lex to the text they came from"] = function()
	local count = 0
	local function visit(path: string)
		for _, entry in fs.readDir(path) do
			local child = `{path}/{entry}`
			if fs.isDir(child) then
				visit(child)
				continue
			end
			local source = fs.readFile(child)
			local lexed, problem = Game.lexer.Lex(source)
			assert(lexed, `{child}: {problem}`)
			local cursor = 1
			for _, token in lexed.tokens do
				local gap = string.sub(source, cursor, token.start - 1)
				assert(not string.find(gap, "%S") or string.find(gap, "%-%-"), `{child}:{token.line}: skipped {gap}`)
				assert(newlines(string.sub(source, 1, token.start - 1)) + 1 == token.line, `{child}: wrong line at {token.text}`)
				cursor = token.stop + 1
			end
			count += 1
		end
	end
	visit("src/plugin")
	assert(count > 50)
end

return Spec
