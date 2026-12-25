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
-- the story's own code, or the table its module returns.
local function mount(shoot: () -> any, keep: boolean?, asked: { [string]: any }?, controls: any?, place: any?, renders: { number }?, drawn: any?, render: any?): (boolean, any, { any })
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
				if ... == story and type(render) == "table" then return true, render end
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
	local group = { EntryType = "ControlGroup", Controls = { Edge = roblox.Color3.new(1, 0, 0) } }
	local cases: { [string]: any } = {
		['no control "Look.Edg"; it has Look.Edge'] = { controls = { Look = { Edg = 1 } } },
		['control Look.Edge is a colour'] = { controls = { Look = { Edge = "red" } } },
		["control Look is a group"] = { controls = { Look = 5 } },
		['no control "Titel"; it has Fill, Look, Title'] = { controls = { Titel = "Hi" } },
		['control Fill is a colour'] = { controls = { Fill = "red" } },
		['background must be "r,g,b"'] = { background = "#fff" },
	}
	for expected, asked in cases do
		local ok, reply = mount(picture, nil, asked, { Title = "a", Fill = roblox.Color3.new(1, 0, 0), Look = group })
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
	assert(string.find(reply.content[1].text, "drew nothing", 1, true), reply.content[1].text)
end

Spec["a group of controls reaches a story as a table of their values, and one of them can be asked for"] = function()
	local controls = {
		Title = "Hi",
		Size = { EntryType = "ControlGroup", Controls = {
			Width = { EntryType = "Control", Type = "Slider", ControlValue = 10 },
			Pad = { EntryType = "ControlGroup", Controls = { Left = 1, Right = 2 } },
		} },
	}
	local got: any = nil
	local function draw(props: any) got = props.controls end
	local Vide = {
		source = function(value: any): any return function(): any return value end end,
		root = function(run: () -> ()): any
			run()
			return function() end
		end,
	}
	for kind, story in { generic = { render = draw, controls = controls }, vide = { vide = Vide, story = draw, controls = controls } } :: { [string]: any } do
		local ok, reply = mount(picture, nil, { controls = { Size = { Pad = { Left = 7 } } } }, nil, nil, nil, nil, story)
		assert(ok and not reply.isError, if ok then reply.content[1].text else reply)
		local function read(value: any): any return if kind == "vide" then value() else value end
		local size = got.Size
		assert(read(got.Title) == "Hi" and read(size.Width) == 10 and read(size.Pad.Left) == 7 and read(size.Pad.Right) == 2, `{kind} got other values`)
		assert(string.find(reply.content[1].text, "controls: Size.Pad.Left=7, Size.Pad.Right=2, Size.Width=10, Title=Hi", 1, true), reply.content[1].text)
	end
end

-- React and Roact as far as a mount uses them: a hook works only while the renderer draws, and what is mounted holds an
-- element until it is unmounted. A root does its work when the scheduler gets to it, and before 17.2 nothing hurries it.
local function renderer(isOld: boolean?): any
	local drawing: boolean = false
	local said: any = {}
	local function draw(element: any)
		drawing = true
		local ok, problem = pcall(element.component, element.props)
		drawing = false
		if not ok then error(problem, 0) end
		shown.elements += 1
	end
	local function unmount()
		shown.elements -= 1
	end
	local function createElement(component: any, props: any): any
		return { component = component, props = props }
	end
	local pending: { () -> () } = {}
	local function work()
		for _, job in pending do job() end
		table.clear(pending)
	end
	local function schedule(job: () -> ())
		table.insert(pending, job)
		Scope.Task.delay(0, work)
	end
	local function root(kind: string): any
		return function(): any
			said.root = kind
			return {
				render = function(_: any, element: any)
					schedule(function() draw(element) end)
				end,
				unmount = function()
					schedule(unmount)
					if not isOld then work() end
				end,
			}
		end
	end
	said.useState = function(value: any): any
		assert(drawing, "invalid hook call")
		return value
	end
	said.react = { createElement = createElement }
	said.reactRoblox = {
		createRoot = root("deferred"),
		createLegacyRoot = root("legacy"),
		flushSync = if isOld then nil else function(run: () -> ())
			run()
			work()
		end,
	}
	said.roact = { createElement = createElement, unmount = unmount, mount = function(element: any): any
		draw(element)
		return element
	end }
	return said
end

Spec["a React story is drawn by its own renderer with the controls as props, and unmounted after"] = function()
	for _, case in { {}, { renderer = "legacy" }, { isOld = true } } :: { any } do
		local fake = renderer(case.isOld)
		local title: string? = nil
		local ok, reply, left = mount(function(): any
			assert(shown.elements == 1, "the picture was taken with nothing mounted")
			return { content = {} }
		end, nil, { controls = { Title = "Asked" } }, nil, nil, {}, nil, {
			react = fake.react,
			reactRoblox = fake.reactRoblox,
			renderer = case.renderer,
			controls = { Title = "Default" },
			story = function(props: any)
				title = fake.useState(props.controls.Title)
			end,
		})
		assert(ok and not reply.isError, if ok then reply.content[1].text else reply)
		assert(title == "Asked" and fake.root == (case.renderer or "deferred"), `{title} on a {fake.root} root`)
		assert(shown.elements == 0 and #left == 0, "the story is still mounted")
	end
end

Spec["a Roact story is mounted from the element it returns, and unmounted after"] = function()
	local fake = renderer()
	local title: string? = nil
	local ok, reply, left = mount(picture, nil, nil, nil, nil, {}, nil, {
		roact = fake.roact,
		controls = { Title = "Default" },
		story = function(props: any): any
			return fake.roact.createElement(function(given: any)
				title = given.Title
			end, props.controls)
		end,
	})
	assert(ok and not reply.isError, if ok then reply.content[1].text else reply)
	assert(title == "Default" and shown.elements == 0 and #left == 0, `{title}, {shown.elements} still mounted`)
end

Spec["a React story that can't be drawn says why"] = function()
	local fake = renderer()
	local function story() error("no theme", 0) end
	for expected, given in {
		["no theme"] = { react = fake.react, reactRoblox = fake.reactRoblox, story = story },
		["`reactRoblox`"] = { react = fake.react, story = story },
		["a function"] = { react = fake.react, reactRoblox = fake.reactRoblox, story = fake.react.createElement(story, {}) },
	} :: { [string]: any } do
		local ok, reply, left = mount(picture, nil, nil, nil, nil, {}, nil, given)
		assert(ok and reply.isError and #left == 0, `"{expected}" isn't refused`)
		assert(string.find(reply.content[1].text, expected, 1, true), reply.content[1].text)
	end
end

Spec["a story mounted with the display off says its styles may be missing"] = function()
	local ok, reply = mount(picture, nil, nil, nil, nil, nil, { Frames = function(): boolean return false end })
	assert(ok and string.find(reply.content[1].text, "Studio isn't drawing", 1, true), reply.content[1].text)
end

return Spec
