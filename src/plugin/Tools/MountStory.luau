--!strict

-- Mounts a UI Labs story the way the UI Labs plugin would, into a ScreenGui under StarterGui,
-- and hands back a screenshot_ui picture of it. The story file is the contract: the same module
-- the human opens in UI Labs is what this draws, so there is one source of truth for a component.
--
-- Studio's require cache is per instance, and Rojo syncs an edit into the same instance, so a
-- plain require would keep serving the first version. Modules are loaded from source instead,
-- the way UI Labs' hot reloader does it: every require reached from the story runs fresh, with
-- `script` set and string paths ("./root", "../Make") resolved, so the mount matches the plugin.

local Styled = require(script.Parent.Parent.Capture.Styled)
local Deadline = require(script.Parent.Parent.Exec.Deadline)
local Failure = require(script.Parent.Parent.Exec.Failure)
local Reply = require(script.Parent.Parent.Exec.Reply)
local Runner = require(script.Parent.Parent.Exec.Runner)
local Scope = require(script.Parent.Parent.Exec.Scope)
local Steps = require(script.Parent.Parent.Exec.Steps)
local Path = require(script.Parent.Parent.Path)
local ScreenshotUi = require(script.Parent.ScreenshotUi)
local AuditUi = require(script.Parent.AuditUi)

local RunService = game:GetService("RunService")
local StarterGui = game:GetService("StarterGui")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local ScriptEditorService = game:GetService("ScriptEditorService")

local GUI_NAME = "TartStory"
-- Frameworks render on Heartbeats, drawn or not, and React may take a few between one commit and the next.
local QUIET_HEARTBEATS = 5
local RENDER_TIMEOUT = 0.5

type Result = Reply.Result

local Tool = {}

Tool.Definition = {
	name = "mount_story",
	description = "Mounts a UI Labs story (a *.story ModuleScript) into a ScreenGui under "
		.. "StarterGui with the given control values and returns a screenshot_ui picture of it. "
		.. "Handles Vide, React, Roact, generic and function stories. "
		.. "Every module the story requires is loaded from source "
		.. "(like UI Labs' hot reloader), so a just-synced edit is what runs. ReplicatedStorage.Design "
		.. "is linked when it exists. Unless keep is set, the mount is torn down after the screenshot; with keep "
		.. "the ScreenGui stays as StarterGui.TartStory for inspect_style and run_luau probes. "
		.. "audit = true folds audit_ui into the same call; screenshot = false skips the picture.",
	inputSchema = {
		type = "object",
		properties = {
			story = {
				type = "string",
				description = "Dotted path to the *.story module, or to the component or folder that holds it, e.g. StarterPlayer.StarterPlayerScripts.Client.UI.HexStat.",
			},
			controls = {
				type = "object",
				description = "Control values to override the story's defaults, keyed by control name, a group as a table.",
			},
			size = {
				type = "array",
				items = { type = "number" },
				description = "Target frame size in pixels [w, h]. Defaults to [1280, 720].",
			},
			background = {
				type = "string",
				description = 'Target frame colour as "r,g,b" 0-255. Defaults to the story\'s `background` field, else a dark grey.',
			},
			keep = { type = "boolean", description = "Leave the mount in StarterGui.TartStory after the screenshot." },
			scale = {
				type = "number",
				description = "Screenshot scale 0.1-1, passed to screenshot_ui.",
				minimum = 0.1,
				maximum = 1,
			},
			audit = { type = "boolean", description = "Also run audit_ui on the mount and include its report." },
			screenshot = {
				type = "boolean",
				description = "Set false to skip the picture, e.g. for an audit-only check.",
			},
		},
		required = { "story" },
	},
	tags = { title = "Mount Story" },
	timeoutMs = 60000,
}

-- "./x", "../x", "@self/x", "@game/x" relative to `module`, the way Luau string requires read.
local function resolvePath(module: ModuleScript, path: string): ModuleScript
	local current: Instance = module.Parent :: Instance
	for _, part in string.split(path, "/") do
		if part == ".." then
			current = current.Parent :: Instance
		elseif part == "@self" then
			current = module
		elseif part == "@game" then
			current = game
		elseif part ~= "." then
			current = current:FindFirstChild(part) or error(`{path}: no "{part}" under {current:GetFullName()}`, 0)
		end
	end
	if not current:IsA("ModuleScript") then
		current = current:FindFirstChild("init")
			or current:FindFirstChild("Init")
			or error(`{path}: {current:GetFullName()} has no init module`, 0)
	end
	return current :: ModuleScript
end

-- One mount's module loader: fresh results, cached for the mount so a module shared by two
-- components (Vide, Make) is one table.
local function newLoader(): (ModuleScript) -> any
	local cache: { [ModuleScript]: any } = {}
	local loading: { [ModuleScript]: boolean } = {}
	local function load(module: ModuleScript): any
		if cache[module] ~= nil then
			return cache[module]
		end
		if loading[module] then error(`{module:GetFullName()} requires itself, through what it requires`, 0) end
		loading[module] = true
		local chunk, problem = loadstring(ScriptEditorService:GetEditorSource(module), module:GetFullName())
		if not chunk then
			error(problem, 0)
		end
		local globals: { [string]: any } = {
			script = module,
			task = Scope.Task,
			coroutine = Scope.Coroutine,
			require = function(dependency: any)
				local target = if type(dependency) == "string" then resolvePath(module, dependency) else dependency
				if typeof(target) ~= "Instance" or not target:IsA("ModuleScript") then
					error(`{module:GetFullName()}: require of {tostring(dependency)} is not a ModuleScript`, 0)
				end
				return load(target)
			end,
		}
		setfenv(chunk, setmetatable(globals, { __index = getfenv() }) :: any)
		local result = chunk()
		cache[module] = result
		return result
	end
	return load
end

local function parseColor(text: string?): Color3?
	if not text then
		return nil
	end
	local r, g, b = string.match(text, "^%s*(%d+)%s*,%s*(%d+)%s*,%s*(%d+)%s*$")
	if not r then
		return nil
	end
	return Color3.fromRGB(tonumber(r) :: number, tonumber(g) :: number, tonumber(b) :: number)
end

type Values = { [string]: any }

-- UI Labs control entries are a raw default, { EntryType = "Control", ControlValue = default } or, for a group,
-- { EntryType = "ControlGroup", Controls = entries }.
local function groupOf(entry: any): Values?
	return if type(entry) == "table" and entry.EntryType == "ControlGroup" then entry.Controls else nil
end

-- What the story gets for its controls: what was asked for, else their defaults. Adds each to `said`, by its path.
-- Returns nothing but the problem when the story can't take what was asked.
local function resolveControls(controls: Values, asked: Values, said: { string }, path: string): (Values?, string?)
	for name in asked do
		if controls[name] ~= nil then continue end
		local names: { string } = {}
		for known in controls do
			table.insert(names, path .. known)
		end
		table.sort(names)
		return nil, `the story has no control "{path}{name}"; it has {table.concat(names, ", ")}`
	end
	local values: Values = {}
	for name, entry in controls do
		local given: any = asked[name]
		local group = groupOf(entry)
		if group then
			if given ~= nil and type(given) ~= "table" then return nil, `control {path}{name} is a group: give its controls by name` end
			local inner, problem = resolveControls(group, given or {}, said, `{path}{name}.`)
			if not inner then return nil, problem end
			values[name] = inner
			continue
		end
		local value: any = if type(entry) == "table" and entry.EntryType == "Control" then entry.ControlValue else entry
		if typeof(value) == "Color3" and type(given) == "string" then
			value = parseColor(given)
			if not value then return nil, `control {path}{name} is a colour: give "r,g,b" 0-255, not "{given}"` end
		elseif given ~= nil then
			value = given
		end
		values[name] = value
		if value ~= nil then table.insert(said, `{path}{name}={tostring(value)}`) end
	end
	return values
end

local function toSources(source: (any) -> any, controls: Values, values: Values): Values
	local sources: Values = {}
	for name, value in values do
		local group = groupOf(controls[name])
		sources[name] = if group then toSources(source, group, value) else source(value)
	end
	return sources
end

local mounted: { gui: ScreenGui?, cleanup: (() -> ())? } = {}

local function teardown()
	local gui, cleanup = mounted.gui, mounted.cleanup
	mounted.gui, mounted.cleanup = nil, nil
	if cleanup then pcall(cleanup) end
	if gui then gui:Destroy() end
	local stale = StarterGui:FindFirstChild(GUI_NAME)
	if stale then
		stale:Destroy()
	end
end

-- Runs the story and returns its cleanup. `values` are the resolved control values.
local function mountStory(story: any, target: Frame, values: Values): (() -> ())?
	if type(story) == "function" then
		return story(target)
	end
	if type(story) ~= "table" then
		error(`a story module returns a function or a table, not {typeof(story)}`)
	end

	if story.fusion then
		error("Fusion stories aren't supported here; use a Vide, React, generic or function story")
	end
	local render = story.render or story.story
	if type(render) ~= "function" then
		error("story table needs a function: `story` (Vide, React, Roact) or `render` (generic)")
	end

	if story.vide then
		local Vide = story.vide
		local props = { target = target, controls = toSources(Vide.source, story.controls or {}, values) }
		local unroot = Vide.root(function()
			local result = render(props)
			if typeof(result) == "Instance" then
				result.Parent = target
			end
		end)
		return unroot
	end

	local props: Values = { target = target, controls = values }
	if story.roact then
		local handle = story.roact.mount(render(props), target)
		return function()
			story.roact.unmount(handle)
		end
	end

	if story.react then
		local ReactRoblox = story.reactRoblox or error("a React story needs `reactRoblox` beside `react`")
		local root = (if story.renderer == "legacy" then ReactRoblox.createLegacyRoot else ReactRoblox.createRoot)(target)
		local flushSync = ReactRoblox.flushSync
		local function draw()
			root:render(story.react.createElement(render, props))
		end
		-- Rendered later, as a root does by itself, an error only reaches the output.
		if flushSync then flushSync(draw) else draw() end
		return function()
			root:unmount()
			-- React before 17.2 has no flushSync and unmounts on later Heartbeats, in threads that end with this one.
			if not flushSync then
				for _ = 1, QUIET_HEARTBEATS do
					RunService.Heartbeat:Wait()
				end
			end
		end
	end

	-- Controls never change during a mount, so a subscription has nothing to deliver.
	props.subscribe = function(): () -> ()
		return function() end
	end
	local result = render(props)
	if typeof(result) == "Instance" then
		result.Parent = target
		return function()
			result:Destroy()
		end
	end
	return result
end

-- Waits until the story has put something up and then added nothing for a few Heartbeats. One that shows nothing, or
-- never stops adding, is taken as it is when the time is up.
local function awaitRender(target: Frame)
	local quiet: number = 0
	local connection = target.DescendantAdded:Connect(function()
		quiet = 0
	end)
	local deadline = Deadline.Within(Scope.Deadline(), RENDER_TIMEOUT)
	while quiet < QUIET_HEARTBEATS and not Deadline.Passed(deadline) do
		RunService.Heartbeat:Wait()
		quiet = if #target:GetChildren() > 0 then quiet + 1 else 0
	end
	connection:Disconnect()
end

function Tool.Run(arguments: {
	story: string,
	controls: { [string]: any }?,
	size: { number }?,
	background: string?,
	keep: boolean?,
	scale: number?,
	audit: boolean?,
	screenshot: boolean?,
}): (Result, { [string]: any }?)
	teardown()

	local container, problem = Path.Resolve(arguments.story)
	if not container then
		return Reply.Fail(problem :: string)
	end
	local function isStory(instance: Instance): boolean
		return instance:IsA("ModuleScript") and string.match(instance.Name, "%.story$") ~= nil
	end
	local stories: { ModuleScript } = {}
	local candidates: { Instance } = if isStory(container) then { container } else container:GetChildren()
	for _, child in candidates do
		if isStory(child) then table.insert(stories, child :: ModuleScript) end
	end
	local found: ModuleScript? = stories[1]
	if not found then
		return Reply.Fail(`{container:GetFullName()} has no *.story ModuleScript child`)
	end
	local background: Color3? = parseColor(arguments.background)
	if arguments.background and not background then
		return Reply.Fail(`background must be "r,g,b" 0-255, not "{arguments.background}"`)
	end

	local load = newLoader()
	local okRequire, story = Runner.Run(load, { deadline = Scope.Deadline(), what = "the story" }, found)
	if not okRequire then
		return Reply.Fail(`story failed to load: {story}`)
	end

	local asked: Values = arguments.controls or {}
	-- A story that lists no controls is given whatever was asked for.
	local controls: Values = if type(story) == "table" and type(story.controls) == "table" then story.controls else asked
	local said: { string } = {}
	local values, refused = resolveControls(controls, asked, said, "")
	if not values then return Reply.Fail(refused :: string) end

	local size = arguments.size or { 1280, 720 }
	local callOff = Scope.Cleanup(teardown)
	local gui = Instance.new("ScreenGui")
	gui.Name = GUI_NAME
	gui.ResetOnSpawn = false
	gui.IgnoreGuiInset = true
	-- Studio's undo history leaves out what isn't archivable, so a preview never becomes a Ctrl+Z that does nothing.
	gui.Archivable = false
	gui.Parent = StarterGui
	mounted.gui = gui

	local target = Instance.new("Frame")
	target.Name = "Target"
	target.Size = UDim2.fromOffset(size[1], size[2])
	target.AnchorPoint = Vector2.new(0.5, 0.5)
	target.Position = UDim2.fromScale(0.5, 0.5)
	target.BorderSizePixel = 0
	target.BackgroundColor3 = background
		or (
			if type(story) == "table" and typeof(story.background) == "Color3"
				then story.background
				else Color3.fromRGB(24, 24, 28)
		)
	target.Parent = gui

	-- The same fresh Design the story got: its Link puts a StyleLink on the gui.
	local design = ReplicatedStorage:FindFirstChild("Design")
	local unstyled: string? = nil
	if design and design:IsA("ModuleScript") then
		local linked, why = Runner.Run(function()
			local Design = load(design)
			if type(Design) == "table" and type(Design.Link) == "function" then Design.Link(gui) end
		end, { deadline = Scope.Deadline(), what = "Design" })
		if not linked then unstyled = Failure.Text(why) end
	end

	local okMount, cleanupOrError = Runner.Run(mountStory, { deadline = Scope.Deadline(), what = "the story" }, story, target, values)
	if not okMount then
		return Reply.Fail(`story errored while mounting: {cleanupOrError}`)
	end
	mounted.cleanup = if type(cleanupOrError) == "function" then cleanupOrError else nil

	awaitRender(target)
	local drew: boolean = #target:GetChildren() > 0
	local stale = Styled.Await()

	local mountPath = `StarterGui.{GUI_NAME}`
	local result: Result, job: { [string]: any }? = { content = {} }, nil
	if arguments.screenshot ~= false then
		result, job = ScreenshotUi.Run({
			root = mountPath,
			scale = arguments.scale,
			name = `story-{string.gsub(string.gsub(found.Name, "%.story$", ""), "[^%w_-]", "")}`,
		})
	end
	if arguments.audit then
		local auditResult = AuditUi.Run({ root = `{mountPath}.{target.Name}` })
		for _, item in auditResult.content do
			table.insert(result.content, item)
		end
	end

	local summary = { `mounted {found:GetFullName()} at {size[1]}x{size[2]}` }
	if not drew then table.insert(summary, "the story drew nothing; get_logs shows what it printed or raised") end
	if unstyled then
		table.insert(summary, `drawn without ReplicatedStorage.Design, which failed: {unstyled}`)
	end
	if stale then table.insert(summary, stale) end
	if #stories > 1 then
		local others: { string } = {}
		for index = 2, #stories do
			table.insert(others, stories[index].Name)
		end
		table.insert(summary, `other stories there, by their own path: {table.concat(others, ", ")}`)
	end
	table.sort(said)
	if #said > 0 then
		table.insert(summary, `controls: {table.concat(said, ", ")}`)
	end
	if arguments.keep then
		callOff()
		-- Only what is parented while archivable can be undone.
		local step = Steps.Begin(`mount_story {found.Name}`)
		gui.Parent = nil
		gui.Archivable = true
		gui.Parent = StarterGui
		if step then step.Finish() end
		table.insert(summary, `kept as StarterGui.{GUI_NAME} until the next mount_story`)
	end

	local header: { type: "text", text: string } = { type = "text", text = table.concat(summary, "\n") }
	table.insert(result.content, 1, header)
	return result, job
end

return Tool
