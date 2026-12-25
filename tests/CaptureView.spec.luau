--!strict

local fs = require("@lune/fs")
local luau = require("@lune/luau")
local roblox: any = require("@lune/roblox")
local task = require("@lune/task")
local CameraHold = require("../src/plugin/Capture/CameraHold")
local loadPlugin = require("./loadPlugin")

local CFrame: any = roblox.CFrame
local Vector3: any = roblox.Vector3

local Spec: { [string]: () -> () } = {}

local function expect(label: string, actual: any, wanted: any): ()
	assert(actual == wanted, `{label}: expected {wanted}, got {actual}`)
end

local function signal(): any
	local handlers: { [any]: any } = {}
	return {
		Fire = function(...: any): ()
			for _, handler in table.clone(handlers) do
				handler(...)
			end
		end,
		Connect = function(_: any, handler: any): any
			local key = {}
			handlers[key] = handler
			return { Disconnect = function() handlers[key] = nil end }
		end,
		Wait = function() task.wait() end,
	}
end

type World = {
	Tool: any,
	posts: { any },
	seen: { any },
	camera: any,
	scales: { string },
	selection: { any },
	bindings: () -> number,
	-- Every device chosen, and what the edit session was told, in order.
	chosen: { string },
	loan: any,
	loans: any,
	-- The one chosen, how the phone is turned, and how wide the view is.
	device: () -> string,
	studioTest: any,
}

type Options = {
	running: boolean?,
	client: boolean?,
	answer: string?,
	failShot: number?,
	width: number?,
	still: boolean?,
	permission: string?,
	-- Seconds the server takes to read a picture Studio wrote.
	filing: number?,
	-- Frames the UI keeps moving for after the device changed.
	slides: number?,
	held: string?,
	turned: string?,
}

-- A Studio small enough to step by hand: a camera, a render step, a game that moves the camera.
local Deadline = loadPlugin("Exec/Deadline")
local Scope = loadPlugin("Exec/Scope")

local function studio(options: Options): World
	local posts: { any } = {}
	local seen: { any } = {}
	local scales: { string } = {}
	local selection: { any } = { "a part" }
	local renderStepped, heartbeat = signal(), signal()
	local bound: { [string]: { priority: number, run: () -> () } } = {}
	local width = options.width or 320
	local chosen: { string } = {}
	local device = "default"
	local turned: { [string]: string } = { default = "LandscapeRight", xbox = "LandscapeRight", iphone_16 = options.turned or "Portrait" }
	-- Studio resizes the view some frames after it has answered.
	local viewport, resizesIn = { X = width, Y = width * 9 // 16 }, 0
	local slides = 0
	local studioTest = { EditModeActive = false }

	local stored: any = {
		CFrame = CFrame.new(1, 2, 3), Focus = CFrame.new(0, 0, 0), FieldOfView = 70, CameraType = "Custom",
	}
	local changed: { [string]: any } = {}
	local camera: any = setmetatable({}, {
		__index = function(_: any, key: string): any
			if key == "GetPropertyChangedSignal" then
				return function(_: any, property: string): any
					changed[property] = changed[property] or signal()
					return changed[property]
				end
			end
			if key == "ViewportSize" then
				return viewport
			end
			return stored[key]
		end,
		__newindex = function(_: any, key: string, value: any): ()
			stored[key] = value
			if changed[key] then changed[key].Fire() end
		end,
	})

	local workspace: any = {
		CurrentCamera = camera,
		GetDescendants = function(): { any } return {} end,
		GetFullName = function(): string return "Workspace" end,
		IsA = function(): boolean return false end,
	}

	local function resize()
		if device == "iphone_16" then
			viewport = if turned[device] == "Portrait" then { X = 413, Y = 735 } else { X = 735, Y = 413 }
		else
			viewport = { X = if device == "xbox" then 1920 else width, Y = if device == "xbox" then 1080 else width * 9 // 16 }
		end
	end

	local function frame(): ()
		if options.still then heartbeat.Fire() return end
		slides = math.max(0, slides - 1)
		resizesIn -= 1
		if resizesIn == 0 then resize() end
		local order: { any } = {}
		for _, binding in bound do table.insert(order, binding) end
		if options.running then
			table.insert(order, { priority = 200, run = function()
				camera.CFrame = camera.CFrame * CFrame.new(1, 0, 0)
			end })
		end
		table.sort(order, function(a: any, b: any): boolean return a.priority < b.priority end)
		for _, step in order do step.run() end
		renderStepped.Fire()
		heartbeat.Fire()
	end

	-- Like the engine's: the picture is only there some frames after it was asked for.
	local function picture(size: any, failure: string?): any
		local readyAt = os.clock() + 0.005
		return setmetatable({
			Resolution = size,
			GetErrors = function(): { string } return { failure :: string } end,
			GetBuffer = function(): buffer return buffer.create(size.X * size.Y * 4) end,
			ScaleAsync = function(_: any, _: any, newSize: any): any
				table.insert(scales, `{newSize.X}x{newSize.Y}`)
				return picture(newSize)
			end,
		}, { __index = function(_: any, key: string): any
			if key ~= "BufferStatus" then return nil end
			return if os.clock() < readyAt then "Pending" elseif failure then "Error" else "Ready"
		end })
	end

	local services: any = {
		Players = { LocalPlayer = { FindFirstChildOfClass = function(): any
			return { ScreenOrientation = { Name = options.held or "Sensor" }, QueryDescendants = function(): { any }
				return { { AbsolutePosition = { X = slides, Y = 0 }, AbsoluteSize = { X = 9, Y = 9 } } }
			end }
		end } },
		StudioDeviceSimulatorService = {
			GetDeviceListAsync = function(): { string } return { "iphone_16", "xbox" } end,
			GetDeviceAsync = function(): string return device end,
			GetOrientationAsync = function(): any return { Name = turned[device] or "LandscapeRight" } end,
			SetDeviceAsync = function(_: any, id: string): ()
				task.wait()
				device = id
				resizesIn = 3
				slides = options.slides or 0
				table.insert(chosen, id)
			end,
			SetOrientationAsync = function(_: any, orientation: any): ()
				local way = orientation.Name
				assert(device == "iphone_16", "orientation can only be set on mobile (phone or tablet) devices")
				if turned[device] == way then return end
				turned[device] = way
				-- Unlike another device, this has its size at once.
				resize()
				table.insert(chosen, way)
			end,
		},
		StudioTestService = studioTest,
		CaptureService = {
			TakeScreenshotCaptureAsync = function(_: any, done: any, how: any): ()
				table.insert(seen, { ui = how.UICaptureMode, CFrame = camera.CFrame, FieldOfView = camera.FieldOfView, selected = #selection })
				task.delay(0.005, done, "Success")
			end,
		},
		EncodingService = {
			Base64Encode = function(_: any, data: buffer): buffer return buffer.fromstring(tostring(buffer.len(data))) end,
			CompressBuffer = function(_: any, data: buffer): buffer return data end,
		},
		HttpService = { GenerateGUID = function(): string return "0123-4567-89ab-cdef" end },
		RunService = {
			RenderStepped = renderStepped,
			Heartbeat = { Wait = function(): () frame() task.wait() end },
			IsRunning = function(): boolean return options.running == true end,
			IsClient = function(): boolean return options.client ~= false end,
			BindToRenderStep = function(_: any, name: string, priority: number, run: () -> ()): () bound[name] = { priority = priority, run = run } end,
			UnbindFromRenderStep = function(_: any, name: string): () bound[name] = nil end,
		},
		Selection = {
			Get = function(): { any } return selection end,
			Set = function(_: any, parts: { any }): () selection = parts end,
		},
		StudioCaptureService = {
			CanCaptureScreenshot = function(): boolean return options.permission == nil end,
			RequestScreenshotPermissionAsync = function(): boolean
				if options.permission == "unsupported" then error("Feature not supported yet.") end
				if options.permission == "broken" then error("the dialog fell over") end
				return options.permission == "granted"
			end,
			CaptureScreenshot = function(_: any, how: any): any
				table.insert(seen, { ui = how.UICaptureMode, CFrame = camera.CFrame, FieldOfView = camera.FieldOfView, selected = #selection, slides = slides })
				return picture(camera.ViewportSize, if options.failShot == #seen then "lens cap" else nil)
			end,
		},
	}

	local modules: any = {
		Bridge = {
			Connection = function(): any return { player = 1 } end,
			Invoke = function(_: string, asked: any): (boolean, any)
				task.wait()
				table.insert(chosen, asked.action)
				return true, {}
			end,
			Post = function(directive: any): (boolean, string)
				table.insert(posts, directive)
				task.wait()
				if directive.kind == "capture_method" then return true, "tiles" end
				if directive.asked then
					local reply = if #posts <= 2 then "again" else "ok:812"
					task.wait(options.filing or 0)
					directive.shotsByThen = #seen
					return true, reply
				end
				return true, options.answer or "ok:"
			end,
		},
		CameraHold = CameraHold,
		Deadline = Deadline,
		Scope = Scope,
		Path = { Resolve = function(): (any, string) return nil, "no such path" end },
		Session = { IsRunning = function(): boolean return options.still == true end },
	}
	local folder: any = setmetatable({}, { __index = function(_: any, name: string): any return modules[name] end })
	modules.Capture = folder
	modules.Exec = folder
	modules.Playtest = folder
	modules.Parent = folder
	local enum: any = {
		CameraType = { Scriptable = "Scriptable" },
		RenderPriority = { First = { Value = 0 }, Last = { Value = 2000 } },
		ResamplerMode = { Default = "Default" },
		StudioCaptureScreenshotFormat = { RGBA8 = "RGBA8" },
		StudioCaptureBufferStatus = { Ready = "Ready", Error = "Error" },
		ScreenshotCaptureResult = { Success = "Success" },
		UICaptureMode = { None = "none", All = "all" },
		CompressionAlgorithm = {},
		ScreenOrientation = { Portrait = { Name = "Portrait" }, LandscapeLeft = { Name = "LandscapeLeft" }, LandscapeRight = { Name = "LandscapeRight" } },
	}

	local environment: any = {
		script = { Parent = folder },
		require = function(module: any): any return module end,
		game = { Name = "Place", GetService = function(_: any, name: string): any return services[name] or error(`no {name}`) end },
		workspace = workspace,
		Enum = enum,
		CFrame = CFrame,
		Vector3 = Vector3,
		Vector2 = { new = function(x: number, y: number): any return { X = x, Y = y } end },
		task = task,
		DateTime = { now = function(): any return { UnixTimestampMillis = os.clock() * 1000 } end },
	}
	local function run(name: string): any
		local source = string.gsub(fs.readFile(`src/plugin/{name}.luau`), "local FRAME_TIMEOUT = 5", "local FRAME_TIMEOUT = 0.1")
		return (luau.load :: any)(source, { debugName = name, environment = environment })()
	end
	modules.Drawn = run("Exec/Drawn")
	modules.View = run("Capture/View")
	modules.Device = run("Capture/Device")
	modules.Loans = run("Playtest/Loans")
	modules.DeviceLoan = run("Capture/DeviceLoan")
	local Tool = run("Tools/CaptureView")
	return {
		Tool = Tool, posts = posts, seen = seen, camera = camera, scales = scales,
		selection = selection, chosen = chosen, loan = modules.DeviceLoan, loans = modules.Loans,
		device = function(): string return `{device} {turned.iphone_16} {viewport.X}` end, studioTest = studioTest,
		bindings = function(): number
			local count = 0
			for _ in bound do count += 1 end
			return count
		end,
	}
end

local CAMERAS = {
	{ name = "door", pos = { 0, 5, 0 }, lookAt = { 0, 5, -10 }, fov = 40 },
	{ name = "door", pos = { 0, 50, 0 }, lookAt = { 0, 5, -10 } },
}

function Spec.AClientWithNothingAskedShowsWhatThePlayerSees()
	local world = studio({ running = true })
	local result, resultJob = world.Tool.Run({ context = "client" })
	assert(not result.isError, result.content[1].text)
	expect("one shot", #world.seen, 1)
	expect("HUD in it", world.seen[1].ui, "all")
	expect("never held", world.camera.CFrame.Y, 2)
	expect("unmarked", resultJob.plain, true)
end

function Spec.PosedViewsOfARunningGameLeaveTheHudOutAndGiveTheCameraBack()
	local world = studio({ running = true })
	local result, resultJob = world.Tool.Run({ context = "client", cameras = CAMERAS })
	assert(not result.isError, result.content[1].text)
	expect("repeated name", table.concat(resultJob.angles, "|"), "door|door 2")
	for index, height in { 5, 50 } do
		expect(`shot {index} HUD`, world.seen[index].ui, "none")
		expect(`shot {index} selection`, world.seen[index].selected, 0)
		expect(`shot {index} from the pose`, world.seen[index].CFrame.Y, height)
	end
	expect("fov", `{world.seen[1].FieldOfView} {world.seen[2].FieldOfView}`, "40 70")

	-- The game slides its camera one stud per frame and must never have started from a pose.
	expect("own height kept", world.camera.CFrame.Y, 2)
	assert(world.camera.CFrame.X > 4, "the game's own movement was lost")
	expect("own fov", world.camera.FieldOfView, 70)
	expect("own type", world.camera.CameraType, "Custom")
	expect("nothing left bound", world.bindings(), 0)
end

function Spec.AnErrorMidwayStillRestoresTheView()
	local world = studio({ running = true, failShot = 2 })
	local result = world.Tool.Run({ context = "client", cameras = CAMERAS })
	assert(not result.isError, "the first view should survive")
	assert(string.find(result.content[1].text, "door 2: .*lens cap"), result.content[1].text)
	expect("camera back", world.camera.CFrame.Y, 2)
	expect("nothing left bound", world.bindings(), 0)

	-- The view must be free for the next caller too.
	local retry, retryJob = world.Tool.Run({ context = "client", cameras = CAMERAS })
	expect("second run", #retryJob.angles, 2)
end

function Spec.ACancelledCaptureStopsBetweenShotsAndGivesTheViewBack()
	local world = studio({ running = true })
	local deadline = Deadline.In(nil)
	Scope.Adopt(Scope.Root(deadline, 0))
	local shots = {}
	for index = 1, 6 do
		shots[index] = { name = `v{index}`, pos = { 0, 5, 0 }, lookAt = { 0, 5, -10 } }
	end
	task.spawn(function()
		while #world.seen < 2 do
			task.wait()
		end
		Deadline.Cancel(deadline)
	end)
	world.Tool.Run({ context = "client", cameras = shots })
	assert(#world.seen < 6, "it took every shot")
	expect("camera back", world.camera.CFrame.Y, 2)
	expect("nothing left bound", world.bindings(), 0)
end

function Spec.EachDeviceShowsThePlayersViewOnceItsUiIsStill()
	local world = studio({ running = true, width = 1576, slides = 3 })
	local result, job = world.Tool.Run({ devices = { "desktop", "phone", "phone portrait" } })
	assert(not result.isError, result.content[1].text)
	local names = "desktop 1576x886, phone 735x413, phone portrait 413x735"
	expect("what it says", result.content[1].text, `What client 1 sees on {names}.`)
	expect("labels", table.concat(job.angles, ", "), names)
	expect("packed", job.devices, true)
	expect("at the usual width", job.maxSide, 1568)
	for index, shot in world.seen do
		expect(`HUD in {index}`, shot.ui, "all")
		expect(`UI still in {index}`, shot.slides, 0)
	end
	expect("only the large one is scaled", table.concat(world.scales, " "), "1568x880 784x440")
	task.wait()
	expect("switches", table.concat(world.chosen, " "), "hold device iphone_16 hold device LandscapeLeft Portrait iphone_16 default hold device")
	expect("all as it was for the next call", world.device(), "default Portrait 1576")

	local edit = studio({})
	local posed, posedJob = edit.Tool.Run({ context = "plugin", devices = { "phone", "xbox" }, cameras = { CAMERAS[1] } })
	assert(not posed.isError, posed.content[1].text)
	expect("one camera in edit", table.concat(posedJob.angles, ", "), "phone 735x413, xbox 1920x1080")
	expect("HUD out", edit.seen[1].ui, "none")
	expect("nobody told", table.concat(edit.chosen, " "), "iphone_16 LandscapeLeft xbox iphone_16 Portrait default")
end

function Spec.ADeviceIsNotShownAtTheSizeOfTheOneBefore()
	local world = studio({ running = true, turned = "LandscapeLeft" })
	local _, job = world.Tool.Run({ devices = { "phone portrait", "console" } })
	expect("sizes", table.concat(job.angles, ", "), "phone portrait 413x735, console 1920x1080")
end

function Spec.AUiThatNeverHoldsStillIsTakenAnyway()
	local world = studio({ running = true, slides = 1e6 })
	expect("taken", #select(2, world.Tool.Run({ devices = { "phone" } })).angles, 1)
end

function Spec.DevicesRefusedChangeNothing()
	for words, asked in {
		["there is no device \"fridge\""] = { devices = { "phone", "fridge" } },
		["1 to 6"] = { devices = {} },
		["can't hold this game upright: StarterGui.ScreenOrientation is LandscapeSensor"] = { devices = { "phone portrait" } },
		["one view"] = { devices = { "phone" }, cameras = CAMERAS },
	} :: { [string]: any } do
		local world = studio({ running = true, held = "LandscapeSensor" })
		local result = world.Tool.Run(asked)
		assert(result.isError and string.find(result.content[1].text, words, 1, true), result.content[1].text)
		expect("nothing chosen", #world.chosen, 0)
	end
end

function Spec.TheDeviceComesBackHoweverTheCaptureEnds()
	local failed = studio({ running = true, failShot = 1 })
	assert(failed.Tool.Run({ devices = { "phone" } }).isError, "the only shot failed")
	expect("after an error", failed.device(), "default Portrait 320")

	local cancelled = studio({ running = true, slides = 1e6 })
	local deadline = Deadline.In(nil)
	task.spawn(function()
		while #cancelled.chosen < 3 do task.wait() end
		Deadline.Cancel(deadline)
	end)
	Scope.Adopt(Scope.Root(deadline, 0))
	cancelled.Tool.Run({ devices = { "phone", "xbox" } })
	expect("after a cancel", cancelled.device(), "default Portrait 320")

	local unloaded = studio({ running = true, slides = 1e6 })
	local caller = task.spawn(function()
		Scope.Adopt(Scope.Root(Deadline.In(nil), 0))
		unloaded.Tool.Run({ devices = { "phone" } })
	end)
	while #unloaded.chosen < 3 do task.wait() end
	task.cancel(caller)
	Scope.CleanAll()
	task.wait(0.1)
	expect("after an unload", unloaded.device(), "default Portrait 320")
end

function Spec.TheEditSessionPutsBackWhatADeadClientCouldNot()
	local home = { id = "default", turned = "LandscapeRight" }
	for wasReturned, wanted in { [false] = "iphone_16 LandscapeLeft default", [true] = "" } do
		local world = studio({})
		world.loan.Hold({ home })
		world.loan.Hold({ { id = "iphone_16", turned = "LandscapeLeft" }, home })
		task.wait(0.05)
		expect("not while the test runs", #world.chosen, 0)
		if wasReturned then world.loan.Hold(nil) end
		world.studioTest.EditModeActive = true
		task.wait(0.1)
		expect(`returned: {wasReturned}`, table.concat(world.chosen, " "), wanted)
	end
	local other = studio({})
	other.loan.Hold({ { id = "xbox", turned = "LandscapeRight" } })
	other.loans.ReturnAll()
	expect("a multiplayer client's own device", #other.chosen, 0)
end

function Spec.WhatACaptureLeavesIsUndoneBeforeWhatItsTestBorrowed()
	local world = studio({})
	local order: { number } = {}
	world.loans.Undo("device", function() table.insert(order, #world.chosen) end)
	world.loan.Hold({ { id = "default", turned = "LandscapeRight" } })
	world.loans.ReturnAll()
	expect("the test's comes last", table.concat(order, " "), "1")
end

function Spec.APluginUnloadedMidCaptureGivesTheViewBack()
	local world = studio({ running = true })
	local caller = task.spawn(function()
		Scope.Adopt(Scope.Root(Deadline.In(nil), 0))
		world.Tool.Run({ context = "client", cameras = CAMERAS })
	end)
	while #world.seen < 1 do
		task.wait()
	end
	task.cancel(caller)
	Scope.CleanAll()
	expect("camera back", world.camera.CFrame.Y, 2)
	expect("nothing left bound", world.bindings(), 0)
	expect("selection", world.selection[1], "a part")
end

function Spec.EveryAngleItKnowsIsOffered()
	local world = studio({})
	local offered = world.Tool.Definition.inputSchema.properties.angles.items.enum
	expect("offered", table.concat(offered, " "), "back front iso left ne nw right top")
	for _, angle in offered do
		expect(angle, select(2, world.Tool.Run({ angles = { angle } })).angles[1], angle)
	end
end

function Spec.TheEditCameraComesBackAsItWas()
	local world = studio({})
	local result, resultJob = world.Tool.Run({})
	expect("four angles", table.concat(resultJob.angles, "|"), "iso|front|left|back")
	expect("sheet width", resultJob.maxSide, 1568)
	expect("camera", world.camera.CFrame, CFrame.new(1, 2, 3))
	expect("type", world.camera.CameraType, "Custom")
end

function Spec.StudioHalvesDownToTheTileSoNoPixelIsSkipped()
	local world = studio({ width = 2560 })
	world.Tool.Run({ angles = { "iso" }, maxSide = 784 })
	expect("half a sheet", table.concat(world.scales, " "), "1568x882 784x441")
	world = studio({ width = 2560 })
	world.Tool.Run({ angles = { "iso" }, maxSide = 384 })
	expect("one small view", table.concat(world.scales, " "), "1536x864 768x432 384x216")
	world = studio({ width = 320 })
	world.Tool.Run({ angles = { "iso" } })
	expect("never upscaled", #world.scales, 0)
end

function Spec.PermissionIsAskedForOnceAndRefusalExplained()
	expect("granted", studio({ permission = "granted" }).Tool.Run({}).isError, nil)
	for permission, words in { denied = "Ask them to allow it", broken = "the dialog fell over" } do
		local world = studio({ permission = permission })
		local result = world.Tool.Run({})
		expect("nothing taken another way", #world.seen, 0)
		assert(result.isError and string.find(result.content[1].text, words), result.content[1].text)
	end
end

function Spec.AStudioThatCannotAskYetTakesThePictureItself()
	local world = studio({ running = true, permission = "unsupported" })
	local result, resultJob = world.Tool.Run({ context = "client", cameras = CAMERAS })
	assert(not result.isError, result.content[1].text)
	expect("both", table.concat(resultJob.angles, "|"), "door|door 2")
	expect("one retaken, two kept", #world.seen, 3)
	expect("HUD out", world.seen[3].ui, "none")
	expect("from the pose", world.seen[3].CFrame.Y, 50)
	expect("its process, once known", world.posts[4].process, "812")
	expect("camera back", world.camera.CFrame.Y, 2)

	local slow = studio({ running = true, permission = "unsupported", filing = 0.3 })
	expect("three views", #slow.Tool.Run({ context = "client", cameras = { CAMERAS[1], CAMERAS[1], CAMERAS[1] } }).content, 1)
	expect("the last is taken while the server still reads the one before", slow.posts[4].shotsByThen, 4)

	local seen = studio({ running = true, permission = "unsupported" })
	seen.Tool.Run({ context = "client" })
	expect("HUD in", seen.seen[1].ui, "all")
end

function Spec.NoViewIsOneClearLine()
	local server = studio({ running = true, client = false }).Tool.Run({ context = "server" })
	assert(server.isError and string.find(server.content[1].text, "use context client"), server.content[1].text)
	local covered = studio({ still = true }).Tool.Run({})
	assert(covered.isError and string.find(covered.content[1].text, "playtest is running"), covered.content[1].text)
end

function Spec.AFrameGoesWholeAndARefusalIsPassedOn()
	local world = studio({ running = true, width = 1600 })
	world.Tool.Run({ maxSide = 8000 })
	expect("one method, one frame", #world.posts, 2)
	expect("every byte", tonumber(world.posts[2].pixels), 1600 * 900 * 4)
	local refused = studio({ running = true, answer = "the disk is full" }).Tool.Run({})
	assert(refused.isError and string.find(refused.content[1].text, "the disk is full"), refused.content[1].text)
end

return Spec
