--!strict

-- Code longer than one script's Source, against a Studio that refuses it there and takes it, or not, through
-- ScriptEditorService.

local loadPlugin = require("./loadPlugin")

local Spec = {}

local MAX = 199999

type Studio = { denied: boolean?, update: ((given: string) -> string)? }

local function compiler(studio: Studio): (code: string) -> string?
	local function newScript(): any
		local fields: any = {}
		return setmetatable({ fields = fields }, {
			__index = fields,
			__newindex = function(_: any, key: string, value: any)
				if key == "Source" then
					if studio.denied then error("lacking permission") end
					if #value > MAX then error("String too long") end
				end
				fields[key] = value
			end,
		})
	end
	local editor = {
		UpdateSourceAsync = function(_: any, target: any, callback: (old: string) -> string)
			if not studio.update then error("not available here") end
			target.fields.Source = studio.update(callback(target.fields.Source or ""))
		end,
	}
	local globals = {
		Instance = { new = newScript },
		game = { GetService = function(_: any, name: string): any return if name == "ScriptEditorService" then editor else {} end },
	}
	local Source = loadPlugin("Exec/Source", { globals = globals })
	local Host = loadPlugin("Exec/Host", { modules = { Source = Source }, globals = globals })
	Host.Scratch = function() return nil end
	local ran: string? = nil
	local name: string? = nil
	local Inject = loadPlugin("Exec/Inject", { modules = { Host = Host, Input = {} }, globals = {
		pcall = function(run: any, target: any, ...: any): ...any
			-- What require would be given.
			if type(target) == "table" and target.fields then
				ran, name = target.fields.Source, target.Name or target.fields.Name
				return true, function() end
			end
			return pcall(run, target, ...)
		end,
	} })
	return function(code: string): (string?, string?)
		ran = nil
		local _, problem = Inject.Compile(code)
		assert((ran == nil) == (problem ~= nil), "it ran and failed, or did neither")
		assert(not ran or string.find(ran, code, 1, true), "other code ran")
		return problem, name
	end
end

local long = `return "{string.rep("x", 300_000)}"`

Spec["code the server read from a file runs under that file's name"] = function()
	local _, name = compiler({})("--[[@src/my dir/Kit.luau]]return 1")
	assert(name == "src/my dir/Kit.luau", name)
	local _, other = compiler({})("--[[not a file]]return 1")
	assert(string.find(other :: string, "^chunk%d+$"), other)
end

Spec["code longer than Source takes runs through the script editor's own way"] = function()
	assert(compiler({ update = function(given) return given end })(long) == nil)
end

Spec["code Studio won't take says how long it is, the limit and why, and never blames the permission"] = function()
	for _, studio in { {}, { update = function(given: string): string return string.sub(given, 1, MAX) end } } :: { Studio } do
		local problem = compiler(studio)(long) :: string
		assert(string.find(problem, "300%d%d%d characters") and string.find(problem, "199999", 1, true), problem)
		assert(not string.find(problem, "injection", 1, true), problem)
	end
end

Spec["a plugin that may write no script at all is told to ask for the permission"] = function()
	local problem = compiler({ denied = true })("return 1") :: string
	assert(string.find(problem, "allow script injection", 1, true), problem)
end

return Spec
