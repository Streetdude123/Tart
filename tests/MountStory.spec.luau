--!strict

local roblox: any = require("@lune/roblox")

local loadPlugin = require("./loadPlugin")

local Spec = {}

local Deadline = loadPlugin("Exec/Deadline")
local Scope = loadPlugin("Exec/Scope")

-- Mounts a story as Dispatch would run the tool. `shoot` is what screenshot_ui does. Returns the tool's outcome and
-- what is in StarterGui afterwards.
local function mount(shoot: () -> any, keep: boolean?, asked: { [string]: any }?, controls: any?): (boolean, any, { any })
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
			typeof = roblox.typeof or typeof,
			Instance = { new = function(class: string): any
				local created: any = { Destroy = function()
					table.clear(mounted)
				end }
				if class == "ScreenGui" then table.insert(mounted, created) end
				return created
			end },
			game = { GetService = function(_: any, name: string): any
				return if name == "StarterGui" then starterGui else { FindFirstChild = function() end }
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
	assert(ok and #left == 1)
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

return Spec
