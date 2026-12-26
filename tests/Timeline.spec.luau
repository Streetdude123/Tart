--!strict

-- run_timeline itself, over the real parts of one simulated playtest server.

local expectContains = require("./expectContains")
local fakePlaytest = require("./fakePlaytest")
local loadPlugin = require("./loadPlugin")

local Spec = {}

local function run(arguments: any, seconds: number?): (any, string)
	local world = fakePlaytest()
	local bridge = world.plugin("Bridge")
	local Deadline = world.plugin("Exec/Deadline")
	function bridge.Test(): any
		return { running = "1s old, 1 client", connected = true, player = 1 }
	end
	function bridge.Invoke(_: string, part: any, limit: number): (boolean, any)
		return true, (world.tool("TimelinePart", part, Deadline.In(limit)))
	end
	function bridge.CtxMeet(): boolean
		return true
	end
	function bridge.CtxSnapshot(): any
		return { values = table.clone(world.ctx), notes = table.clone(world.notes), writes = {} }
	end
	local reply = world.tool("RunTimeline", arguments, Deadline.In(seconds))
	return reply, reply.content[1].text
end

local function server(at: number, code: string, more: { [string]: any }?): any
	local event: any = more or {}
	event.at, event.context, event.code = at, "server", code
	return event
end

Spec["a duration that kept the run open long after its events is named, and a short tail isn't"] = function()
	local events = { server(0, "return 1"), server(0.5, "task.wait(0.5)") }
	local reply = run({ events = events, duration = 9 })
	expectContains(reply.structuredContent.notes[1], "every event had returned after 1.0s, and duration held the run open for 8.5s more")
	for _, short in { { events = events, duration = 2 }, { events = events } } do
		assert(#run(short).structuredContent.notes == 0)
	end
end

Spec["a job of some minutes is waited for, as is a duration that long"] = function()
	local _, text = run({ events = { server(0, "return 1") }, duration = 301 })
	expectContains(text, "duration is 0 to 300 seconds")
	local _, late = run({ events = { server(700, "return 1") } }, 500)
	expectContains(late, "an event is at 700s, and this call has 474s left")
end

Spec["a run that is cut short, or whose event fails, gives back all it had by then, the assertion's answer included"] = function()
	local cut, text = run({
		events = { server(0, "ctx.log = {} table.insert(ctx.log, 'one') return 'first'"), server(0, "while true do task.wait() end", { blocking = true }), server(0.1, "ctx.never = true") },
		assertion = "return #ctx.log",
	}, 40)
	assert(cut.isError and cut.structuredContent.ctx.log[1] == "one" and cut.structuredContent.value == 1, text)
	assert(cut.structuredContent.returned["server at 0s"] == "first" and cut.structuredContent.ctx.never == nil, text)
	expectContains(text, "the blocking event at 0s never returned, so 1 event(s) after it never started")

	local failed, why = run({ events = { server(0, "ctx.got = 5 error('boom')"), server(0, "return 'fine'") }, assertion = "return ctx.got" })
	assert(failed.isError and failed.structuredContent.value == 5 and failed.structuredContent.returned["server at 0s (2)"] == "fine", why)
	expectContains(why, "FAIL -- server failed; assertion returned 5")
end

Spec["an assertion may leave out its return"] = function()
	local events = { server(0, "ctx.got = 5") }
	for assertion, isPassed in { ["ctx.got == 5"] = true, ["ctx.got == 6"] = false, ["(ctx.got == 5) and ctx.none == nil"] = true } do
		local reply, text = run({ events = events, assertion = assertion })
		assert(reply.structuredContent.passed == isPassed, `{assertion}: {text}`)
	end
end

Spec["a field an event doesn't have is named, not ignored"] = function()
	local _, text = run({ events = { server(0, "return 1", { name = "setup" }) } })
	expectContains(text, "events[1] can't take name; an event has at, context")
end

Spec["what code changed in several tables of one key is sent in the order it got them"] = function()
	local sent: { number } = {}
	local tables = loadPlugin("Timeline/Tables", {}).New(function(_: string, value: any)
		table.insert(sent, value.at)
	end, error)
	for at = 1, 30 do
		local value: any = {}
		tables.Hold("state", value)
		value.at = at
	end
	tables.Send()
	for index, at in sent do
		assert(at == index, `number {at} went {index}th`)
	end
	assert(#sent == 30)
end

return Spec
