--!strict

-- The half of GameVm that lives in the running game. GameVm copies this module in and a small Script
-- there calls it, so everything below runs in the game's VM, against the game's require cache.
--
-- Results cross back as text or JSON: a BindableFunction mangles mixed and sparse tables and can't
-- carry a function, and a module table is usually full of those.

type Deps = {
	Serialize: any,
	LibCache: any,
	Runner: any,
	Query: any,
	Load: (module: any) -> any,
	Encode: (value: any) -> string,
	-- The library modules GameVm keeps in the game: name -> { hash, module }.
	Libs: () -> { [string]: { hash: string, module: any } },
}

export type Request = {
	timeout: number?,
	-- A ModuleScript returning the condition to wait for.
	waitUntil: any?,
	-- text or json; nil sends both.
	format: string?,
	-- Libraries the snippet mentions, in the order to load them.
	libs: { string }?,
}

export type Reply = { ok: boolean, text: string?, data: string? }

local LIB_TIMEOUT = 10

return function(deps: Deps): (payload: any, request: Request?) -> Reply
	local state: { [string]: any } = {}
	local gizmo: any
	local libs = deps.LibCache.new(function(_: string, module: any): any
		local ok: boolean, produced: any = deps.Runner.Run(deps.Load(module), { timeout = LIB_TIMEOUT }, gizmo)
		if not ok then error(produced, 0) end
		return produced
	end)

	local members: { [string]: any } = {
		state = state,
		lib = libs.Table,
		Serialize = deps.Serialize,
		Find = deps.Query.Find,
		Rows = deps.Query.Rows,
		Count = deps.Query.Count,
		Grep = deps.Query.Grep,
		reset = function()
			table.clear(state)
			libs.Unload()
		end,
	}
	gizmo = setmetatable({}, {
		__index = members,
		__newindex = function(_: any, key: any)
			error(`gizmo.{tostring(key)} is built in; use gizmo.state.{tostring(key)}`, 2)
		end,
	})

	local function syncLibs(names: { string })
		local present = deps.Libs()
		local known: { [string]: any } = table.clone(libs.Entries())
		for name: string in known do
			if not present[name] then libs.Remove(name) end
		end
		for name: string, entry in present do
			libs.Set(name, entry.hash, entry.module)
		end
		libs.Preload(names)
	end

	return function(payload: any, given: Request?): Reply
		if typeof(payload) ~= "Instance" or not payload:IsA("ModuleScript") then
			return { ok = false, text = "payload must be a ModuleScript" }
		end
		local request: Request = given or {}
		syncLibs(request.libs or {})

		local loaded: boolean, chunk: any = pcall(deps.Load, payload)
		if not loaded then return { ok = false, text = tostring(chunk) } end
		local condition: any = nil
		if request.waitUntil then
			loaded, condition = pcall(deps.Load, request.waitUntil)
			if not loaded then return { ok = false, text = `waitUntil: {condition}` } end
		end

		local ok: boolean, value: any = deps.Runner.Run(chunk, { timeout = request.timeout, waitUntil = condition }, gizmo)
		if not ok then return { ok = false, text = tostring(value) } end

		local reply: Reply = { ok = true }
		if request.format ~= "json" then reply.text = deps.Serialize.Render(value) end
		if request.format ~= "text" then
			local encoded: boolean, data: any = pcall(deps.Encode, { value = deps.Serialize.ToJsonValue(value) })
			if encoded then
				reply.data = data
			elseif not reply.text then
				return { ok = false, text = `the result can't be sent as JSON: {data}` }
			end
		end
		return reply
	end
end
