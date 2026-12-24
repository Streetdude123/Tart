--!strict

-- Runs one snippet with the full `gizmo` vocabulary and says what it gave back. The same file runs
-- in the plugin's VM and in the game's; whichever one requires it is where the snippet runs.

local Host = require(script.Parent.Host)
local Inject = require(script.Parent.Inject)
local Libs = require(script.Parent.Libs)
local Serialize = require(script.Parent.Serialize)

local Snippet = {}

export type Request = {
	code: string,
	waitUntil: string?,
	timeoutSeconds: number?,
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

function Snippet.Run(request: Request): Outcome
	Libs.Preload(`{request.code}\n{request.waitUntil or ""}`)
	local ok: boolean, produced: any =
		Inject.Run(request.code, Libs.Env, request.timeoutSeconds, request.waitUntil)
	if not ok then
		return { ok = false, text = Host.Explain(tostring(produced)) }
	end

	local directive: any = if type(produced) == "table" then produced.postProcess else nil
	if directive then
		return {
			ok = true,
			text = `a {tostring(directive.kind)} job for the Gizmo server to finish`,
			directive = directive,
		}
	end

	local outcome: Outcome = { ok = true }
	if request.format ~= "json" then outcome.text = Serialize.Render(produced) end
	if request.format ~= "text" then outcome.data = Serialize.ToJsonValue(produced) end
	return outcome
end

return Snippet
