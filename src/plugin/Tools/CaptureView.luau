--!strict

-- Takes 1-6 pictures of the 3D view, in edit or in a running test client, and has the Gizmo server
-- stitch them into one contact sheet: far fewer vision tokens than separate screenshots.
--
-- StudioCaptureService hands over the pixels of whichever view is being drawn, so edit and every test
-- client go through the same steps: aim, shoot, scale to the size on the sheet, send. The last two
-- happen while the next view renders.

local CoreGui = game:GetService("CoreGui")
local EncodingService = game:GetService("EncodingService")
local HttpService = game:GetService("HttpService")
local RunService = game:GetService("RunService")

local Bridge = require(script.Parent.Parent.Bridge)
local Path = require(script.Parent.Parent.Path)
local Session = require(script.Parent.Parent.Playtest.Session)
local View = require(script.Parent.Parent.Capture.View)

local DEFAULT_ANGLES: { string } = { "iso", "front", "left", "back" }

local ANGLE_DIRS: { [string]: Vector3 } = {
	iso = Vector3.new(-0.72, 0.58, 0.85).Unit,
	ne = Vector3.new(0.72, 0.58, 0.85).Unit,
	nw = Vector3.new(-0.72, 0.58, -0.85).Unit,
	front = Vector3.new(0, 0.18, 1).Unit,
	back = Vector3.new(0, 0.25, -1).Unit,
	left = Vector3.new(-1, 0.22, 0).Unit,
	right = Vector3.new(1, 0.22, 0).Unit,
	top = Vector3.new(0, 0.99, 0.12).Unit,
}

local FRAME_TIMEOUT = 5
local PERMISSION_TIMEOUT = 25
-- Bytes per message before base64 adds a third. The server takes 8 MB over a socket; HttpService,
-- which a test server uses, refuses a body over 1 MB.
local PART_BYTES: { [string]: number } = { websocket = 3 * 1024 * 1024, http = 700 * 1024 }
-- 1568 px is 56 vision patches of 28 px: two columns stay readable for 42% fewer tokens than 2048.
local DEFAULT_MAX_SIDE = 1568
local DEFAULT_MAX_SIDE_THREE_COLUMNS = 2048
local AS_SEEN = "player"
local VIEW_FROZEN = "Studio's 3D view isn't drawing frames, so there is nothing to capture. Retrying won't help. "
	.. "Ask the user to click inside the 3D view, or to save and restart Studio if it stays frozen. run_luau checks still work."
local ALLOW_FIRST = "Studio needs the user's OK before Gizmo may take screenshots. Ask them to allow it in Studio, then call again."
local PLAYTEST_HAS_VIEW = "A playtest is running, so Studio isn't drawing the edit view; use context client."

local Tool = {}

Tool.Definition = {
	name = "capture_view",
	description = "Captures 1-6 views (preset angles around a target OR custom cameras) into ONE labeled JPEG contact sheet, then restores the camera. context client captures the running game with its HUD hidden; without target, angles or cameras it is exactly what the player sees. Studio must not be minimized.",
	inputSchema = {
		type = "object",
		properties = {
			target = {
				type = "string",
				description = "Optional dotted path to a Model, BasePart, or Folder (defaults to Workspace).",
			},
			angles = {
				type = "array",
				description = 'Preset angles around target (default ["iso","front","left","back"]). Also: ne, nw.',
				items = {
					type = "string",
					enum = { "iso", "front", "back", "left", "right", "top" },
				},
			},
			cameras = {
				type = "array",
				description = "Custom shots (max 6), good for interiors and close-ups. Overrides angles.",
				items = {
					type = "object",
					properties = {
						name = { type = "string" },
						pos = { type = "array", items = { type = "number" } },
						lookAt = { type = "array", items = { type = "number" } },
						fov = { type = "number" },
					},
					required = { "name", "pos", "lookAt" },
				},
			},
			maxSide = {
				type = "integer",
				description = "Max sheet width in pixels (default 1568, or 2048 past four views; never upscales the viewport).",
				minimum = 384,
				maximum = 8000,
			},
			context = {
				type = "string",
				description = "Which DataModel. Defaults to plugin, the edit view. server has no view.",
				enum = { "plugin", "server", "client" },
			},
			player = { type = "integer", description = "Which test client, 1-based.", minimum = 1, maximum = 8 },
		},
	},
	example = 'gizmo.capture_view({cameras: [{name: "front", pos: [0,120,300], lookAt: [0,80,0]}], maxSide: 2048})',
	tags = { title = "Capture 3D Contact Sheet", readOnly = true },
	timeoutMs = 60000,
}

local function computeBounds(target: Instance): (Vector3, Vector3)
	if target:IsA("Model") then
		local cf, size = target:GetBoundingBox()
		return cf.Position, size
	end
	if target:IsA("BasePart") then
		return target.Position, target.Size
	end

	local minV = Vector3.new(math.huge, math.huge, math.huge)
	local maxV = Vector3.new(-math.huge, -math.huge, -math.huge)
	local found = false
	for _, d in target:GetDescendants() do
		if d:IsA("BasePart") and d.Name ~= "Baseplate" and d.Name ~= "Terrain" then
			found = true
			local p = d.Position
			local half = d.Size * 0.5
			minV = Vector3.new(math.min(minV.X, p.X - half.X), math.min(minV.Y, p.Y - half.Y), math.min(minV.Z, p.Z - half.Z))
			maxV = Vector3.new(math.max(maxV.X, p.X + half.X), math.max(maxV.Y, p.Y + half.Y), math.max(maxV.Z, p.Z + half.Z))
		end
	end
	if not found then
		return Vector3.zero, Vector3.new(40, 40, 40)
	end
	return (minV + maxV) * 0.5, maxV - minV
end

local function createCornerMarkers(): ScreenGui
	local gui = Instance.new("ScreenGui")
	gui.Name = "__GIZMO_ViewMarkers"
	gui.IgnoreGuiInset = true
	gui.DisplayOrder = 999999
	gui.Archivable = false

	local corners = {
		{ pos = UDim2.fromScale(0, 0), anchor = Vector2.new(0, 0), color = Color3.fromRGB(255, 0, 255) },
		{ pos = UDim2.fromScale(1, 0), anchor = Vector2.new(1, 0), color = Color3.fromRGB(0, 255, 255) },
		{ pos = UDim2.fromScale(0, 1), anchor = Vector2.new(0, 1), color = Color3.fromRGB(0, 255, 255) },
		{ pos = UDim2.fromScale(1, 1), anchor = Vector2.new(1, 1), color = Color3.fromRGB(255, 0, 255) },
	}
	for _, spec in corners do
		local frame = Instance.new("Frame")
		frame.Size = UDim2.fromOffset(4, 4)
		frame.Position = spec.pos
		frame.AnchorPoint = spec.anchor
		frame.BorderSizePixel = 0
		frame.BackgroundColor3 = spec.color
		frame.Parent = gui
	end
	gui.Parent = CoreGui
	return gui
end

-- RenderStepped never fires while the view is frozen, so the deadline runs on Heartbeat, which does.
local function framesDrawn(count: number): boolean
	local drawn: number = 0
	local connection: RBXScriptConnection = RunService.RenderStepped:Connect(function(): ()
		drawn += 1
	end)
	local startedAt: number = os.clock()
	while drawn < count and os.clock() - startedAt < FRAME_TIMEOUT do
		RunService.Heartbeat:Wait()
	end
	connection:Disconnect()
	return drawn >= count
end

local function waitUntil(seconds: number, ready: () -> boolean): boolean
	local deadline = os.clock() + seconds
	while not ready() and os.clock() < deadline do
		RunService.Heartbeat:Wait()
	end
	return ready()
end

-- Looked up per call, so a Studio without it loses this tool and not the whole plugin.
local function captureService(): any
	return (game :: any):GetService("StudioCaptureService")
end

-- Studio remembers the answer, so only the first capture ever asks. Returns why there is no permission.
local function permissionProblem(): string?
	local service = captureService()
	if service:CanCaptureScreenshot() then
		return nil
	end
	local answered, granted, failure = false, false, nil :: any
	task.spawn(function()
		local ok, result = pcall(service.RequestScreenshotPermissionAsync, service)
		answered, granted = true, ok and result
		failure = if ok then nil else result
	end)
	waitUntil(PERMISSION_TIMEOUT, function()
		return answered
	end)
	if failure then
		return `This Studio won't take screenshots for a plugin: {failure}`
	end
	return if granted then nil else ALLOW_FIRST
end

local function finished(capture: any): any
	local status = Enum.StudioCaptureBufferStatus :: any
	waitUntil(FRAME_TIMEOUT, function()
		return capture.BufferStatus == status.Ready or capture.BufferStatus == status.Error
	end)
	if capture.BufferStatus == status.Error then
		error(table.concat(capture:GetErrors(), "; "), 0)
	elseif capture.BufferStatus ~= status.Ready then
		error(VIEW_FROZEN, 0)
	end
	return capture
end

local function shoot(withUi: boolean): any
	return finished(captureService():CaptureScreenshot({
		Format = (Enum :: any).StudioCaptureScreenshotFormat.RGBA8,
		UICaptureMode = if withUi then Enum.UICaptureMode.All else Enum.UICaptureMode.None,
	}))
end

-- The size one view has on the sheet, by the same rule as the server's grid.
local function tileSize(native: Vector2, views: number, maxSide: number): (number, number)
	local columns = if views == 1 then 1 elseif views <= 4 then 2 else 3
	local width = math.min(native.X, maxSide // columns)
	return width, math.max(1, math.round(width * native.Y / native.X))
end

-- Bilinear reads four pixels, so past a halving it would skip some. Halving down to the last step
-- averages them all.
local function scaled(capture: any, width: number, height: number): any
	local times = 1
	while width * times * 2 < capture.Resolution.X do
		times *= 2
	end
	while times >= 1 do
		if width * times < capture.Resolution.X then
			capture = finished(capture:ScaleAsync(Enum.ResamplerMode.Default, Vector2.new(width * times, height * times)))
		end
		times //= 2
	end
	return capture
end

-- Returns what went wrong, if anything did.
local function send(batchId: string, name: string, capture: any, zstd: boolean): string?
	local pixels: buffer = capture:GetBuffer()
	if zstd then
		pixels = EncodingService:CompressBuffer(pixels, Enum.CompressionAlgorithm.Zstd, 1)
	end
	local total = buffer.len(pixels)
	local partBytes = PART_BYTES[(Bridge.Connection() :: any).transport or "websocket"] or PART_BYTES.http
	for offset = 0, total - 1, partBytes do
		local part = buffer.create(math.min(partBytes, total - offset))
		buffer.copy(part, 0, pixels, offset, buffer.len(part))
		local ok, reply = Bridge.Post({
			kind = "capture_frame",
			batchId = batchId,
			angle = name,
			width = capture.Resolution.X,
			height = capture.Resolution.Y,
			zstd = zstd,
			offset = offset,
			total = total,
			pixels = buffer.tostring(EncodingService:Base64Encode(part)),
		})
		if not ok or (reply ~= "more" and string.sub(reply, 1, 3) ~= "ok:") then
			return reply
		end
	end
	return nil
end

type CameraSpec = {
	name: string,
	pos: { number },
	lookAt: { number },
	fov: number?,
}

type ShotPlan = {
	name: string,
	-- Absent when the player's own view is wanted.
	pos: Vector3?,
	lookAt: Vector3?,
	fov: number?,
}

local function toVec3(raw: any): Vector3?
	if type(raw) ~= "table" then
		return nil
	end
	local x = tonumber(raw[1] or raw.x or raw.X)
	local y = tonumber(raw[2] or raw.y or raw.Y)
	local z = tonumber(raw[3] or raw.z or raw.Z)
	if not x or not y or not z then
		return nil
	end
	return Vector3.new(x, y, z)
end

local function problem(text: string): { [string]: any }
	return { content = { { type = "text", text = text } }, isError = true }
end

type Arguments = { target: string?, angles: { string }?, cameras: { CameraSpec }?, maxSide: number?, name: string? }

-- The views asked for and a line about their subject, or what is wrong with the request.
local function planShots(arguments: Arguments, camera: Camera): ({ ShotPlan }?, string)
	local shots: { ShotPlan } = {}
	local names: { [string]: number } = {}
	local function add(name: string, pos: Vector3?, lookAt: Vector3?, fov: number?)
		-- Frames are filed by name, so a repeated one would replace the first.
		local count = (names[name] or 0) + 1
		names[name] = count
		table.insert(shots, { name = if count > 1 then `{name} {count}` else name, pos = pos, lookAt = lookAt, fov = fov })
	end

	if type(arguments.cameras) == "table" and #arguments.cameras > 0 then
		for index, spec in arguments.cameras do
			local pos = if type(spec) == "table" then toVec3(spec.pos) else nil
			local lookAt = if type(spec) == "table" then toVec3(spec.lookAt) else nil
			if #shots < 6 and pos and lookAt and (pos - lookAt).Magnitude > 0.01 then
				local name = if type(spec.name) == "string" and spec.name ~= "" then spec.name else `cam_{index}`
				add(name, pos, lookAt, if type(spec.fov) == "number" then math.clamp(spec.fov, 20, 110) else nil)
			end
		end
		if #shots == 0 then
			return nil, "capture_view: cameras array had no valid {name, pos, lookAt} entries."
		end
		return shots, ""
	end

	local hasTarget = type(arguments.target) == "string" and arguments.target ~= ""
	local hasAngles = type(arguments.angles) == "table" and #arguments.angles > 0
	if RunService:IsRunning() and not hasTarget and not hasAngles then
		add(AS_SEEN)
		return shots, ""
	end

	local target: Instance = workspace
	if hasTarget then
		local resolved, reason = Path.Resolve(arguments.target :: string)
		if not resolved then
			return nil, reason or `Could not resolve "{arguments.target}"`
		end
		target = resolved
	end
	local angles: { string } = {}
	for _, angle in (if hasAngles then arguments.angles else {}) :: { string } do
		if #angles < 6 and type(angle) == "string" and ANGLE_DIRS[angle] then
			table.insert(angles, angle)
		end
	end
	if #angles == 0 then
		angles = DEFAULT_ANGLES
	end

	local center, size = computeBounds(target)
	local radius = math.max(size.Magnitude * 0.5, 4)
	local distance = (radius / math.sin(math.rad(math.clamp(camera.FieldOfView, 20, 100)) * 0.5)) * 1.15
	for _, angle in angles do
		add(angle, center + ANGLE_DIRS[angle] * distance, center)
	end
	return shots, ` of {target:GetFullName()} (size {math.floor(size.X)}x{math.floor(size.Y)}x{math.floor(size.Z)})`
end

function Tool.Run(arguments: Arguments): { [string]: any }
	if RunService:IsRunning() and not RunService:IsClient() then
		return problem("The test server has no view to capture; use context client.")
	end
	local camera = workspace.CurrentCamera
	if not camera then
		return problem("No CurrentCamera in Workspace.")
	end
	local shots, subject = planShots(arguments, camera)
	if not shots then
		return problem(subject)
	end
	if not framesDrawn(1) then
		return problem(if not RunService:IsRunning() and Session.IsRunning() then PLAYTEST_HAS_VIEW else VIEW_FROZEN)
	end

	local okMethod, method: string = Bridge.Post({ kind = "capture_method", tiles = true })
	local grabsWindow = okMethod and method == "window"
	if not grabsWindow then
		if not (okMethod and string.sub(method, 1, 5) == "tiles") then
			return problem("capture_view needs a newer Gizmo server than the one running; update it from the Gizmo panel and restart it.")
		end
		local refused = permissionProblem()
		if refused then
			return problem(refused)
		end
	end
	local zstd = string.find(method, "zstd", 1, true) ~= nil

	local asSeen = shots[1].pos == nil
	local maxSide = math.clamp(
		math.floor(arguments.maxSide or if #shots > 4 then DEFAULT_MAX_SIDE_THREE_COLUMNS else DEFAULT_MAX_SIDE), 384, 8000)
	local batchId = string.gsub(HttpService:GenerateGUID(false), "-", ""):sub(1, 12)
	local problems: { [number]: string? } = {}
	local taken = 0
	local sending = 0

	local function capture(index: number, shot: ShotPlan)
		if grabsWindow then
			local ok, outcome = Bridge.Post({ kind = "capture_frame", batchId = batchId, angle = shot.name, placeName = game.Name })
			problems[index] = if ok and string.sub(outcome, 1, 3) == "ok:" then nil else outcome
			return
		end
		local picture = shoot(asSeen)
		sending += 1
		task.spawn(function()
			local ok, outcome = pcall(function(): string?
				local width, height = tileSize(picture.Resolution, #shots, maxSide)
				return send(batchId, shot.name, scaled(picture, width, height), zstd)
			end)
			problems[index] = if ok then outcome else tostring(outcome)
			sending -= 1
		end)
	end

	local markers = if grabsWindow then createCornerMarkers() else nil
	local okRun, runErr = View.With(camera, function(aim)
		for index, shot: ShotPlan in shots do
			if shot.pos and shot.lookAt then
				aim(shot.pos, shot.lookAt, shot.fov)
				if not framesDrawn(2) then
					error(VIEW_FROZEN, 0)
				end
			end
			if workspace.CurrentCamera ~= camera then
				error("the game switched to another camera mid-capture; try again", 0)
			end
			capture(index, shot)
			taken = index
		end
	end)
	if markers then
		markers:Destroy()
	end
	while sending > 0 do
		RunService.Heartbeat:Wait()
	end

	local captured: { string } = {}
	local errors: { string } = {}
	for index, shot: ShotPlan in shots do
		if problems[index] then
			table.insert(errors, `{shot.name}: {problems[index]}`)
		elseif index <= taken then
			table.insert(captured, shot.name)
		end
	end
	if not okRun then
		table.insert(errors, `{shots[taken + 1].name}: {runErr}`)
	end
	if #captured == 0 then
		return problem(`capture_view captured nothing. {table.concat(errors, "; ")}`)
	end

	local summary = if asSeen then "What the player sees." else `Captured {table.concat(captured, ", ")}{subject}.`
	if #errors > 0 then
		summary ..= ` Errors: {table.concat(errors, "; ")}`
	end
	return {
		content = { { type = "text", text = summary } },
		postProcess = {
			kind = "view",
			batchId = batchId,
			angles = captured,
			maxSide = maxSide,
			name = arguments.name,
			plain = asSeen,
		},
	}
end

return Tool
