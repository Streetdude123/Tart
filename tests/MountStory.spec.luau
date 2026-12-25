--!strict

local roblox: any = require("@lune/roblox")
local task = require("@lune/task")

local loadPlugin = require("./loadPlugin")

local Spec = {}

local Deadline = loadPlugin("Exec/Deadline")
local Runner = loadPlugin("Exec/Runner")
local Scope = loadPlugin("Exec/Scope")
-- The ScreenGui the last story was mounted in.
local shown: any = nil
-- How long the last call had.
local allowed: any = nil

-- Mounts a story as Dispatch would run the tool. `shoot` is what screenshot_ui does. Returns the tool's outcome and
-- what is in StarterGui afterwards. `renders` holds the Heartbeats on which the story adds something, and `render` is
-- the story's own code.
local function mount(shoot: () -> any, keep: boolean?, asked: { [string]: any }?, controls: any?, place: any?, renders: { number }?, drawn: any?, render: (() -> ())?): (boolean, any, { any })
	local mounted: { any } = {}
	local beat: number = 0
	local added: () -> ()
	local heartbeat = { Wait = function()
		beat += 1
		if table.find(renders or {}, beat) then
			shown.elements += 1
			added()
		end
		task.wait()
	end }
	local starterGui = { FindFirstChild = function(): any
		return mounted[1]
	end }
	local story = { Name = "Card.story", IsA = function(): boolean
		return true
	end, GetFullName = function(): string
		return "Card.Card.story"
	end }
	local tool = loadPlugin("Tools/MountStory", {
		drawn = drawn,
		modules = {
			AuditUi = { Run = shoot },
			Failure = { Text = tostring },
			Path = { Resolve = function(path: string): any
				if path == "Card.Card.story" then return story end
				return { IsA = function(): boolean return false end, GetChildren = function(): any
					return { story }
				end }
			end },
			Runner = { Run = function(run: any, options: any, ...: any): (boolean, any)
				local draw = render or function() end
				if ... == story then return true, if controls then { controls = controls, render = draw } else draw end
				return Runner.Run(run, options, ...)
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
				if class == "Frame" then
					created.GetChildren = function(): any return table.create(shown.elements, "element") end
					created.DescendantAdded = { Connect = function(_: any, heard: () -> ()): any
						added = heard
						return { Disconnect = function() end }
					end }
				end
				if class == "ScreenGui" then
					shown = created
					shown.elements = if renders then 0 else 1
					table.insert(mounted, created)
				end
				return created
			end },
			game = { GetService = function(_: any, name: string): any
				return if name == "StarterGui" then starterGui elseif name == "RunService" then { Heartbeat = heartbeat } elseif name == "ScriptEditorService" and place
					then { GetEditorSource = function(_: any, module: any): string return module.Source end }
					else { FindFirstChild = function(): any return if place then place.Design else nil end }
			end },
		},
	})
	allowed = Deadline.In(nil)
	local scope = Scope.Root(allowed, 0)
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

Spec["a story cancelled while it waits is stopped and leaves nothing in the place"] = function()
	local ticks: number = 0
	local ok, reply, left = mount(picture, nil, nil, nil, nil, nil, nil, function()
		task.delay(0.1, Deadline.Cancel, allowed)
		while true do
			ticks += 1
			task.wait()
		end
	end)
	assert(ok and reply.isError, reply)
	assert(string.find(reply.content[1].text, "the story was still running when the call was cancelled and was stopped", 1, true), reply.content[1].text)
	assert(#left == 0, "the story is still in StarterGui")
	local before: number = ticks
	task.wait(0.1)
	assert(before > 1 and ticks == before, "the story went on")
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

Spec["a story whose framework needs a few Heartbeats is read once it has rendered and been drawn, after one wait"] = function()
	local waits: number = 0
	local ok, reply = mount(function(): any
		assert(shown.elements == 3 and shown.drawnWith == 3, `{shown.elements} elements, {shown.drawnWith} of them drawn`)
		return { content = {} }
	end, nil, { audit = true }, nil, nil, { 3, 4, 8 }, { Frames = function(): boolean
		waits += 1
		shown.drawnWith = shown.elements
		return true
	end })
	assert(ok, reply)
	assert(waits == 1, `waited {waits} times`)
end

Spec["a story that shows nothing is still read, soon"] = function()
	local startedAt = os.clock()
	local ok, reply = mount(picture, nil, nil, nil, nil, {})
	assert(ok, reply)
	assert(os.clock() - startedAt < 2)
end

Spec["a story mounted with the display off says its styles may be missing"] = function()
	local ok, reply = mount(picture, nil, nil, nil, nil, nil, { Frames = function(): boolean return false end })
	assert(ok and string.find(reply.content[1].text, "Studio isn't drawing", 1, true), reply.content[1].text)
end

return Spec
