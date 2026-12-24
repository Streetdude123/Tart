--!strict

-- Runs one snippet with the full `gizmo` vocabulary and says what it gave back. The same file runs
-- in the plugin's VM and in the game's; whichever one requires it is where the snippet runs.

local Deadline = require(script.Parent.Deadline)
local Failure = require(script.Parent.Failure)
local Inject = require(script.Parent.Inject)
local Libs = require(script.Parent.Libs)
local Runner = require(script.Parent.Runner)
local Serialize = require(script.Parent.Serialize)

local Snippet = {}

export type Request = {
	code: string,
	waitUntil: string?,
	-- Covers loading libraries, waitUntil and the code.
	deadline: Deadline.Deadline,
	-- What the code sees as `gizmo`, when not the usual.
	env: any?,
	-- text or json skips building the other; nil builds both.
	format: string?,
}

export type Outcome = {
	ok: boolean,
	-- The rendered result, or the failure.
	text: string?,
	-- The result as plain JSON-safe data.
	data: any,
	-- Work the snippet left for the Gizmo server, by returning a table with a postProcess field.
	directive: { [string]: any }?,
}

local function failed(problem: any): Outcome
	return { ok = false, text = Failure.Text(problem) }
end

-- What a value the code produced looks like to the caller.
function Snippet.Answer(produced: any, format: string?): Outcome
	local outcome: Outcome = { ok = true }
	if format ~= "text" then
		local ok: boolean, data: any = pcall(Serialize.ToJsonValue, produced)
		if not ok then return failed(`the code ran, but {data}`) end
		outcome.data = data
	end
	if format ~= "json" then outcome.text = Serialize.Render(produced) end
	return outcome
end

function Snippet.Run(request: Request): Outcome
	local chunk, problem = Inject.Compile(request.code)
	if not chunk then return failed(problem) end
	local predicate: Runner.Chunk? = nil
	if request.waitUntil then
		local condition, reason = Inject.Compile(request.waitUntil)
		if not condition then return failed(`waitUntil: {reason}`) end
		predicate = condition
	end

	local stalled: string? = Libs.Preload(`{request.code}\n{request.waitUntil or ""}`, request.deadline)
	if stalled then return failed(`{stalled}. Code did not run.`) end

	local ok: boolean, produced: any =
		Runner.Run(chunk, { deadline = request.deadline, waitUntil = predicate }, request.env or Libs.Env)
	if not ok then return failed(produced) end

	local directive: any = if type(produced) == "table" then produced.postProcess else nil
	if directive then
		return {
			ok = true,
			text = `a {tostring(directive.kind)} job for the Gizmo server to finish`,
			directive = directive,
		}
	end

	return Snippet.Answer(produced, request.format)
end

return Snippet
