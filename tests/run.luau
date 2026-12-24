--!strict

-- Runs the plugin's pure-logic specs offline: `lune run tests/run`. Prints failures and one summary line.

local process = require("@lune/process")
local task = require("@lune/task")

type Spec = { [string]: () -> () }

local SPECS: { [string]: Spec } = {
	ContextStore = require("./ContextStore.spec"),
	CameraHold = require("./CameraHold.spec"),
	CaptureView = require("./CaptureView.spec"),
	Compiles = require("./Compiles.spec"),
	Contract = require("./Contract.spec"),
	Equiv = require("./Equiv.spec"),
	Exploit = require("./Exploit.spec"),
	GameVm = require("./GameVm.spec"),
	Handover = require("./Handover.spec"),
	HotPaths = require("./HotPaths.spec"),
	Invokes = require("./Invokes.spec"),
	JsonAndScene = require("./JsonAndScene.spec"),
	Load = require("./Load.spec"),
	LibCache = require("./LibCache.spec"),
	Links = require("./Links.spec"),
	Marks = require("./Marks.spec"),
	MountStory = require("./MountStory.spec"),
	LuauScan = require("./LuauScan.spec"),
	Path = require("./Path.spec"),
	PlaceIdentity = require("./PlaceIdentity.spec"),
	Profile = require("./Profile.spec"),
	Query = require("./Query.spec"),
	Report = require("./Report.spec"),
	ReadTools = require("./ReadTools.spec"),
	Remotes = require("./Remotes.spec"),
	Samples = require("./Samples.spec"),
	SceneLint = require("./SceneLint.spec"),
	Scope = require("./Scope.spec"),
	Serialize = require("./Serialize.spec"),
	Session = require("./Session.spec"),
	Source = require("./Source.spec"),
	Settle = require("./Settle.spec"),
	Runner = require("./Runner.spec"),
	Shortening = require("./Shortening.spec"),
	Swap = require("./Swap.spec"),
	ToolSnapshot = require("./ToolSnapshot.spec"),
	Touch = require("./Touch.spec"),
	UiTools = require("./UiTools.spec"),
	UploadImage = require("./UploadImage.spec"),
	Wire = require("./Wire.spec"),
}

-- A wait that never ends has to fail the run rather than hang it.
local CASE_SECONDS: number = 20

local function run(case: () -> ()): (boolean, any)
	local ok: boolean, problem: any = false, `still running after {CASE_SECONDS}s`
	local done: boolean = false
	task.spawn(function()
		ok, problem = pcall(case)
		done = true
	end)
	local startedAt: number = os.clock()
	while not done and os.clock() - startedAt < CASE_SECONDS do
		task.wait()
	end
	return ok, problem
end

local passedCount: number = 0
local failedCount: number = 0

for specName: string, spec: Spec in SPECS do
	for caseName: string, case: () -> () in spec do
		local ok: boolean, problem: any = run(case)
		if ok then
			passedCount += 1
			continue
		end
		failedCount += 1
		print(`FAIL {specName}: {caseName}\n  {problem}`)
	end
end

print(`{passedCount} passed, {failedCount} failed`)
process.exit(if failedCount == 0 then 0 else 1)
