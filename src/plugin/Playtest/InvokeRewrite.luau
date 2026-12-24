--!strict

-- Puts InvokeTap in front of every handler a script sets, by changing the script's text.
--
-- `X.OnServerInvoke = fn` becomes `tap(X).OnServerInvoke = fn`. Only the left side changes, so where
-- the handler ends never matters.

local InvokeSites = require(script.Parent.InvokeSites)
local InvokeTap = require(script.Parent.InvokeTap)

export type Rewritten = {
	-- Nil when nothing in the script could be rewritten.
	source: string?,
	sites: { InvokeSites.Site },
	skipped: { InvokeSites.Skipped },
}

local InvokeRewrite = {}

local TAP = "__GIZMO_tap"
local HELD = "__GIZMO_held"

InvokeRewrite.Mentions = InvokeSites.Mentions

function InvokeRewrite.Rewrite(source: string): Rewritten
	local found = InvokeSites.Find(source)
	local result: Rewritten = { source = nil, sites = found.sites, skipped = found.skipped }
	if #found.sites == 0 then return result end

	-- `order` keeps text added at the same byte in the order it was added.
	local edits: { { start: number, stop: number, text: string, order: number } } = {}
	local function edit(start: number, stop: number, text: string)
		table.insert(edits, { start = start, stop = stop, text = text, order = #edits })
	end

	local holds = false
	for _, site in found.sites do
		if site.declared then holds = true end
	end
	edit(found.codeStart, found.codeStart - 1, `local {TAP}{if holds then `, {HELD}` else ""} = {InvokeTap.Expression()}; `)
	for _, site in found.sites do
		if site.declared then
			-- Still a function statement, so the handler keeps its name in stack traces.
			edit(site.statement, site.statement - 1, `{HELD} = {TAP}({site.target}) `)
			local breaks = string.gsub(string.sub(source, site.start, site.stop), "[^\n]", "")
			edit(site.start, site.stop, HELD .. breaks)
		else
			edit(site.start, site.start - 1, `{TAP}(`)
			edit(site.stop + 1, site.stop, ")")
		end
	end

	table.sort(edits, function(a, b): boolean
		if a.start ~= b.start then return a.start < b.start end
		return a.order < b.order
	end)
	local pieces: { string } = {}
	local cursor = 1
	for _, change in edits do
		table.insert(pieces, string.sub(source, cursor, change.start - 1))
		table.insert(pieces, change.text)
		cursor = change.stop + 1
	end
	table.insert(pieces, string.sub(source, cursor))
	result.source = table.concat(pieces)
	return result
end

return InvokeRewrite
