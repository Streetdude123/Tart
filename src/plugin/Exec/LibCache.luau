--!strict

-- Named libraries that load on first use. No Roblox dependencies on purpose: GameVm copies this
-- module into the playtest, so `gizmo.lib` behaves the same in both VMs.
--
-- Lazy because a library that can't load in one DataModel must not break snippets that never touch it.

local LibCache = {}

type Entry = { hash: string, payload: any }

export type Cache = {
	-- What snippets see as `gizmo.lib`.
	Table: { [string]: any },
	Set: (name: string, hash: string, payload: any) -> (),
	Remove: (name: string) -> (),
	Entries: () -> { [string]: Entry },
	Preload: (names: { string }) -> (),
	Unload: () -> (),
}

-- Library names `code` mentions, each after the libraries its own source mentions.
function LibCache.Mentioned(code: string, sources: { [string]: string }): { string }
	local ordered: { string } = {}
	local visited: { [string]: boolean } = {}
	local names: { string } = {}
	for name: string in sources do
		table.insert(names, name)
	end
	table.sort(names)

	local function visit(text: string)
		for _, name: string in names do
			if visited[name] or not string.find(text, `%f[%w_]{name}%f[^%w_]`) then continue end
			visited[name] = true
			visit(sources[name])
			table.insert(ordered, name)
		end
	end
	visit(code)
	return ordered
end

function LibCache.new(load: (name: string, payload: any) -> any): Cache
	local entries: { [string]: Entry } = {}
	local loading: { [string]: boolean } = {}
	local loaded: { [string]: any } = {}
	-- Kept until the next Preload, so a failed library isn't run again just to fail the same way.
	local failures: { [string]: string } = {}

	local function get(name: string): any
		local entry: Entry? = entries[name]
		if not entry then return nil end
		if loading[name] then error(`lib {name} is still loading, or needs itself`, 0) end
		if failures[name] then error(failures[name], 0) end
		loading[name] = true
		local ok: boolean, value: any = pcall(load, name, entry.payload)
		loading[name] = nil
		if not ok then
			failures[name] = `lib {name}: {value}`
			error(failures[name], 0)
		end
		if entries[name] == entry then loaded[name] = value end
		return value
	end
	setmetatable(loaded :: any, {
		__index = function(_: any, name: any): any
			return get(name)
		end,
	})

	return {
		Table = loaded,
		Set = function(name: string, hash: string, payload: any)
			local existing: Entry? = entries[name]
			if existing and existing.hash == hash then return end
			entries[name] = { hash = hash, payload = payload }
			loaded[name] = nil
			failures[name] = nil
		end,
		Remove = function(name: string)
			entries[name] = nil
			loaded[name] = nil
		end,
		Entries = function(): { [string]: Entry }
			return entries
		end,
		-- A library that yields while loading can't do it inside __index, so snippets' libraries load
		-- here first. Failures wait: __index raises them if the snippet really uses the library.
		Preload = function(names: { string })
			table.clear(failures)
			for _, name: string in names do
				if rawget(loaded :: any, name) == nil then pcall(get, name) end
			end
		end,
		Unload = function()
			table.clear(loaded)
		end,
	}
end

return LibCache
