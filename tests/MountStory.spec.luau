--!strict

local roblox: any = require("@lune/roblox")

local loadPlugin = require("./loadPlugin")

local Spec = {}

local Deadline = loadPlugin("Exec/Deadline")
local Scope = loadPlugin("Exec/Scope")

-- Mounts a story as Dispatch would run the tool. `shoot` is what screenshot_ui does. Returns the tool's outcome and
-- what is in StarterGui afterwards.
local function mount(shoot: () -> any, keep: boolean?): (boolean, any, { any })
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
			Path = { Resolve = function(): any
				return { GetChildren = function(): any
					return { story }
				end }
			end },
			Runner = { Run = function(run: any, _: any, ...: any): (boolean, any)
				if ... == story then return true, function() end end
				return pcall(run, ...)
			end },
			ScreenshotUi = { Run = shoot },
		},
		globals = {
			UDim2 = roblox.UDim2,
			Vector2 = roblox.Vector2,
			Color3 = roblox.Color3,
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
	local ok, reply = pcall(tool.Run, { story = "Card", keep = keep })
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

return Spec
