--!strict

-- Runs one snippet with the full `tart` vocabulary and says what it gave back. The same file runs
-- in the plugin's VM and in the game's; whichever one requires it is where the snippet runs.

local Deadline = require(script.Parent.Deadline)
local Failure = require(script.Parent.Failure)
local Inject = require(script.Parent.Inject)
local Libs = require(script.Parent.Libs)
local Runner = require(script.Parent.Runner)
local Scope = require(script.Parent.Scope)
local Serialize = require(script.Parent.Serialize)

local Snippet = {}

export type Request = {
	code: string,
	waitUntil: string?,
	-- Covers loading libraries, waitUntil and the code.
	deadline: Deadline.Deadline,
	-- What the code sees as `tart`, when not the usual.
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
}

export type Options = {
	timeoutSeconds: number?,
	waitUntil: string?,
	format: string?,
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
	if format ~= "json" then
		-- What it returned may have metamethods of its own.
		local ok: boolean, text: any = pcall(Serialize.Render, produced)
		if not ok then return failed(`the code ran, but what it returned can't be shown: {Failure.Text(text)}`) end
		outcome.text = text
	end
	return outcome
end

-- An expression says as clearly as a body what to wait for, and without `return` it never came true.
local function compileCondition(source: string): (Runner.Chunk?, string?)
	if not string.find(source, "%f[%w_]return%f[^%w_]") or string.find(source, "^%s*%(") then
		local condition = Inject.Compile(`return {source}`)
		if condition then return condition, nil end
	end
	return Inject.Compile(source)
end

function Snippet.Run(request: Request): Outcome
	local chunk, problem = Inject.Compile(request.code)
	if not chunk then return failed(problem) end
	local predicate: Runner.Chunk? = nil
	if request.waitUntil then
		local condition, reason = compileCondition(request.waitUntil)
		if not condition then return failed(`waitUntil: {reason}`) end
		predicate = condition
	end

	local stalled: string? = Libs.Preload(`{request.code}\n{request.waitUntil or ""}`, request.deadline)
	if stalled then return failed(`{stalled}. Code did not run.`) end

	local ok: boolean, produced: any, note: string? =
		Runner.Run(chunk, { deadline = request.deadline, waitUntil = predicate, code = request.code }, request.env or Libs.Env)
	if not ok then
		local outcome = failed(produced)
		if note then outcome.text = `{outcome.text}\n{note}` end
		return outcome
	end

	return Snippet.Answer(produced, request.format)
end

-- GameVm.Run, over whatever runs a request on that side. Returns ok, the rendered result, and the same result as
-- plain data. The snippet runs as a function body, so `return` works. No timeout means no limit.
function Snippet.Runner(run: (request: Request) -> Outcome): (source: string, options: Options?) -> (boolean, string, any)
	return function(source: string, options: Options?): (boolean, string, any)
		local given: Options = options or {}
		local outcome = run({
			code = source,
			waitUntil = given.waitUntil,
			deadline = Deadline.Within(Scope.Deadline(), given.timeoutSeconds),
			format = given.format,
		})
		return outcome.ok, outcome.text or "", outcome.data
	end
end

return Snippet
