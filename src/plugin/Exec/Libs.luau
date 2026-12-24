--!strict

-- Reusable Luau libraries shipped from the Gizmo server, exposed to every snippet as
-- `gizmo.lib.<Name>`. The source is stored on arrival and compiled once per hash, on first use.

local Inject = require(script.Parent.Inject)
local LibCache = require(script.Parent.LibCache)

export type LibPayload = {
	hash: string,
	source: string,
}

local LOAD_TIMEOUT = 10

local Libs = {
	-- What a library gets as `gizmo`. Env sets it, because Env requires this module.
	Env = nil :: any,
}

local function load(_: string, source: string): any
	local ok: boolean, produced: any = Inject.Run(source, Libs.Env, LOAD_TIMEOUT)
	if not ok then error(produced, 0) end
	return produced
end

local cache: LibCache.Cache = LibCache.new(load)

Libs.Table = cache.Table

local function extractExports(value: any): { string }
	if type(value) ~= "table" then
		return {}
	end
	local keys: { string } = {}
	for key: any in value do
		if type(key) == "string" then
			table.insert(keys, key)
		end
	end
	table.sort(keys)
	return keys
end

-- Compiles right away, and keeps the version already here when the new one fails.
function Libs.Define(name: string, hash: string, source: string): (boolean, any)
	local ok: boolean, produced: any = pcall(load, name, source)
	if not ok then
		return false, `lib {name}: {tostring(produced)}`
	end
	cache.Remove(name)
	cache.Set(name, hash, source)
	cache.Table[name] = produced
	return true, extractExports(produced)
end

function Libs.Sync(incoming: { [string]: LibPayload }?, deleted: { string }?)
	for _, name: string in deleted or ({} :: { string }) do
		cache.Remove(name)
	end
	for name: string, payload: LibPayload in incoming or ({} :: { [string]: LibPayload }) do
		cache.Set(name, payload.hash, payload.source)
	end
end

function Libs.Mentioned(code: string): { string }
	local sources: { [string]: string } = {}
	for name: string, entry in cache.Entries() do
		sources[name] = entry.payload
	end
	return LibCache.Mentioned(code, sources)
end

function Libs.Preload(code: string)
	cache.Preload(Libs.Mentioned(code))
end

function Libs.Sources(): { [string]: { hash: string, payload: string } }
	return cache.Entries()
end

-- Drops what the libraries built up, not their source: the server only ships a source once.
function Libs.Reset()
	cache.Unload()
end

return Libs
