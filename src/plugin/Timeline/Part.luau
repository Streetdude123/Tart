--!strict

-- One DataModel's share of a timeline, in whichever VM this module was required from.

local RunService = game:GetService("RunService")

local Env = require(script.Parent.Parent.Env)
local Deadline = require(script.Parent.Parent.Exec.Deadline)
local Failure = require(script.Parent.Parent.Exec.Failure)
local Inject = require(script.Parent.Parent.Exec.Inject)
local Libs = require(script.Parent.Parent.Exec.Libs)
local Runner = require(script.Parent.Parent.Exec.Runner)
local Runtime = require(script.Parent.Runtime)

local Scope = require(script.Parent.Parent.Exec.Scope)

local Part = {}

export type Request = { events: { Spec }, duration: number?, parts: number?, origin: string, prepare: Deadline.Sent? }

type Spec = { at: number, blocking: boolean?, label: string?, code: string }

-- Returns whether every event ran clean, and what to report.
function Part.Run(request: Request): (boolean, string)
	-- Compiled up front, all of them, before the clock starts: an event that doesn't compile
	-- should stop the run rather than fire a hole in the middle of it.
	local prepare = Deadline.Receive(request.prepare, Scope.Deadline())
	local compiled: { Runtime.Event } = {}
	for index, spec in request.events do
		local run, problem = Inject.Compile(spec.code, "ctx, input, tart")
		if not run then
			return false, `{spec.label or `events[{index}]`} didn't compile: {problem}`
		end
		local stalled = Libs.Preload(spec.code, prepare)
		if stalled then
			return false, `{stalled}. No event ran.`
		end
		local function start(...: any)
			local step = if Runner.Record then Runner.Record(spec.code) else nil
			local ok: boolean, raised: any
			if step then
				ok, raised = pcall(step.Run, run, ...)
				step.Finish()
			else
				ok, raised = pcall(run, ...)
			end
			if ok then return end
			local text: string = Failure.Text(raised, spec.code)
			error(if step and step.note then `{text}. {step.note}` else text, 0)
		end
		table.insert(compiled, { at = spec.at, blocking = spec.blocking, label = spec.label, run = start })
	end

	local ctx = Runtime.Context(request.origin)
	-- Input only exists on a client: UserInputService is client-side, and a virtual keypress on
	-- the server would have nothing to press against.
	local input = if RunService:IsClient() then Runtime.Input() else nil
	local finished: boolean, succeeded: any = Runner.Run(function(): boolean
		return Runtime.Run(compiled, ctx, input, Env.Proxy, { duration = request.duration or 0, parts = request.parts, origin = request.origin }, function(text: string): ()
			ctx:Note(text)
		end)
	end, { deadline = Scope.Deadline(), what = "the timeline" })

	if input then
		input:ReleaseEverything()
		for _, problem in input.problems do
			ctx:Note(`input: {problem}`)
		end
	end
	if not finished then return false, tostring(succeeded) end
	if not succeeded then return false, "event failed" end
	return true, `{request.origin} ran {#compiled} event(s)`
end

return Part
