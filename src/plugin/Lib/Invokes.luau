--!strict

-- The RemoteFunction calls that a watched playtest's logpoints recorded in this VM. Playtest/InvokeHook.luau
-- is what recorded them, from the game's first line on.

export type Call = {
	-- Its label, like "remote at ServerScriptService.Shop:12", when which one it was isn't certain.
	remote: Instance | string,
	-- OnServerInvoke or OnClientInvoke.
	name: string,
	from: string?,
	-- Both are table.pack'd copies.
	args: { [number]: any, n: number },
	results: { [number]: any, n: number }?,
	duration: number?,
	-- An error can be nil, so `failed` says whether there was one.
	failed: boolean?,
	error: any,
	trace: string?,
	-- What to say while there's no result, or because there won't be one.
	why: string,
	-- Arguments the debugger may not have seen; `partial` is also true when there may be more.
	hidden: { [number]: boolean }?,
	partial: boolean?,
	-- What one of `among` calls returned, when it can't be told which.
	maybe: { [number]: any, n: number }?,
	among: number?,
	ended: boolean?,
}

local HUB = "__GIZMO_Invokes"
local MAX_KEPT = 500

local Invokes = {}

local function hub(): any
	return rawget(_G :: any, HUB)
end

local connected: any = nil
local lost = 0

-- Hands over every call so far and each one from now on, then again when it ends. Does nothing until the
-- game has set a handler, so call it before each read.
function Invokes.Connect(hear: (call: Call) -> ())
	local shared = hub()
	if not shared or shared == connected then return end
	connected = shared
	-- An earlier copy of Gizmo in this VM took the calls so far.
	local isTakenOver = shared.sink ~= nil
	local kept: { Call } = shared.calls
	shared.calls = {}
	shared.sink = hear
	if isTakenOver then
		lost = shared.total
		return
	end
	lost = math.max(shared.total - MAX_KEPT, 0)
	for index = math.max(shared.total - MAX_KEPT, 0), shared.total - 1 do
		hear(kept[index % MAX_KEPT + 1])
	end
end

-- How many calls came in before this copy connected and can't be handed over.
function Invokes.Lost(): number
	return lost
end

-- Whether calls to `remote` that this side answers are being recorded.
function Invokes.Covers(remote: Instance): boolean
	local shared = hub()
	return shared ~= nil and shared.covered[remote] == true
end

-- Handlers whose line ran without the debugger seeing the remote or the handler.
function Invokes.Unseen(): { string }
	local labels: { string } = {}
	local shared = hub()
	for label in if shared then shared.unseen else {} :: { [string]: boolean } do
		table.insert(labels, label)
	end
	return labels
end

return Invokes
