--!strict

local roblox: any = require("@lune/roblox")

local loadPlugin = require("./loadPlugin")

local Spec = {}

local Deadline = loadPlugin("Exec/Deadline")
local Scope = loadPlugin("Exec/Scope")
-- The ScreenGui the last story was mounted in.
local shown: any = nil

-- Mounts a story as Dispatch would run the tool. `shoot` is what screenshot_ui does. Returns the tool's outcome and
-- what is in StarterGui afterwards.
local function mount(shoot: () -> any, keep: boolean?, asked: { [string]: any }?, controls: any?, place: any?): (boolean, any, { any })
	local mounted: { any } = {}
	local starterGui = { FindFirstChild = function(): any
		return mounted[1]
	end }
	local story = { Name = "Card.story", IsA = function(): boolean
		return true
	end, GetFullName = function(): string
		return "Card.Card.story"
	end }
	local tool = loadPlugin("Tools/MountStory", {
		modules = {
			AuditUi = {},
			Failure = { Text = tostring },
			Path = { Resolve = function(path: string): any
				if path == "Card.Card.story" then return story end
				return { IsA = function(): boolean return false end, GetChildren = function(): any
					return { story }
				end }
			end },
			Runner = { Run = function(run: any, _: any, ...: any): (boolean, any)
				if ... == story then return true, if controls then { controls = controls, render = function() end } else function() end end
				return pcall(run, ...)
			end },
			ScreenshotUi = { Run = shoot },
		},
		globals = {
			UDim2 = roblox.UDim2,
			Vector2 = roblox.Vector2,
			Color3 = roblox.Color3,
			typeof = function(value: any): string
				return if type(value) == "table" and value.IsA then "Instance" else (roblox.typeof or typeof)(value)
			end,
			Instance = { new = function(class: string): any
				local created: any = { Destroy = function()
					table.clear(mounted)
				end }
				if class == "ScreenGui" then
					shown = created
					table.insert(mounted, created)
				end
				return created
			end },
			game = { GetService = function(_: any, name: string): any
				return if name == "StarterGui" then starterGui elseif name == "ScriptEditorService" and place
					then { GetEditorSource = function(_: any, module: any): string return module.Source end }
					else { FindFirstChild = function(): any return if place then place.Design else nil end }
			end },
		},
	})
	local scope = Scope.Root(Deadline.In(nil), 0)
	Scope.Adopt(scope)
	local arguments: { [string]: any } = asked or {}
	arguments.story = arguments.story or "Card"
	arguments.keep = keep
	local ok, reply = pcall(tool.Run, arguments)
	Scope.Clean(scope)
	return ok, reply, mounted
end

local function picture(): any
	return { content = {} }
end

Spec["a story goes when its picture is taken, and stays when asked to"] = function()
	local ok, _, left = mount(picture)
	assert(ok and #left == 0)
	ok, _, left = mount(picture, true)
	assert(ok and #left == 1 and left[1].Archivable and left[1].Parent, "a kept one is part of the place")
end

Spec["a preview stays out of the undo history"] = function()
	local archivable: boolean? = nil
	mount(function(): any
		archivable = shown.Archivable
		return { content = {} }
	end)
	assert(archivable == false)
end

Spec["a picture that fails leaves no story in the place, even one to keep"] = function()
	local ok, _, left = mount(function()
		error("GetStyled isn't a valid member")
	end, true)
	assert(not ok and #left == 0, "the story is still in StarterGui")
end

Spec["a story can be named itself"] = function()
	local ok, reply = mount(picture, nil, { story = "Card.Card.story" })
	assert(ok and not reply.isError, reply.content and reply.content[1].text or reply)
end

Spec["a control or colour the story can't take is refused, not ignored"] = function()
	local cases: { [string]: any } = {
		['no control "Titel"; it has Fill, Title'] = { controls = { Titel = "Hi" } },
		['control Fill is a colour'] = { controls = { Fill = "red" } },
		['background must be "r,g,b"'] = { background = "#fff" },
	}
	for expected, asked in cases do
		local ok, reply = mount(picture, nil, asked, { Title = "a", Fill = roblox.Color3.new(1, 0, 0) })
		assert(ok and reply.isError and string.find(reply.content[1].text, expected, 1, true), reply.content and reply.content[1].text or reply)
	end
end

-- A place whose Design module holds `source`, and whose modules load as Studio's do.
local function design(source: string, helper: string?): any
	local function module(name: string, text: string): any
		return { Name = name, Source = text, IsA = function() return true end, GetFullName = function(): string return `Kit.{name}` end }
	end
	local made = module("Design", source)
	made.Parent = { FindFirstChild = function(_: any, name: string): any return if name == "Helper" then made.Helper else made end }
	made.Helper = module("Helper", helper or "")
	made.Helper.Parent = made.Parent
	return { Design = made }
end

Spec["a picture without its styles says so, and why"] = function()
	for source, why in {
		["error('no tokens')"] = "no tokens",
		["return { Link = function() error('no sheet') end }"] = "no sheet",
		["return require('./Helper')"] = "requires itself",
	} do
		local ok, reply = mount(picture, nil, nil, nil, design(source, "return require('./Design')"))
		assert(ok, reply)
		local text: string = reply.content[1].text
		assert(string.find(text, "without ReplicatedStorage.Design", 1, true) and string.find(text, why, 1, true), text)
	end
end

return Spec
