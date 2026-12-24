--!strict

-- Runs the plugin's pure-logic specs offline: `lune run tests/run`. Prints failures and one summary line.
-- `lune run tests/run Links` runs the cases whose name, like `Links: messages cross both ways`, contains that.

local process = require("@lune/process")
local task = require("@lune/task")

type Spec = { [string]: () -> () }

local SPECS: { [string]: Spec } = {
	Aim = require("./Aim.spec"),
	ContextStore = require("./ContextStore.spec"),
	CameraHold = require("./CameraHold.spec"),
	CaptureView = require("./CaptureView.spec"),
	Compiles = require("./Compiles.spec"),
	Crashes = require("./Crashes.spec"),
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
	Steps = require("./Steps.spec"),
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

-- Most of a run is waiting, so it's shared between a few processes.
local PARTS: number = 4

local function runPart(part: number, wanted: string?)
	local names: { string } = {}
	local cases: { [string]: () -> () } = {}
	for specName: string, spec: Spec in SPECS do
		for caseName: string, case: () -> () in spec do
			local name: string = `{specName}: {caseName}`
			if wanted and not string.find(string.lower(name), string.lower(wanted), 1, true) then continue end
			table.insert(names, name)
			cases[name] = case
		end
	end
	table.sort(names)
	local passedCount: number = 0
	for index: number = part, #names, if wanted then 1 else PARTS do
		local ok: boolean, problem: any = run(cases[names[index]])
		if ok then
			passedCount += 1
		else
			print(`FAIL {names[index]}\n  {problem}`)
		end
	end
	print(`{passedCount} of {if wanted then #names else (#names - part) // PARTS + 1}`)
	process.exit(0)
end

local first: string? = process.args[1]
local part: number? = if first then tonumber(string.match(first, "^part(%d)$")) else nil
if first then runPart(part or 1, if part then nil else first) end

local passedCount: number, wantedCount: number, doneParts: number = 0, 0, 0
local hasCrashed: boolean = false
for index = 1, PARTS do
	task.spawn(function()
		local result = process.exec("lune", { "run", "tests/run", `part{index}` })
		local passed: string?, wanted: string? = string.match(result.stdout, "(%d+) of (%d+)%s*$")
		if passed and wanted then
			passedCount += tonumber(passed) :: number
			wantedCount += tonumber(wanted) :: number
		else
			hasCrashed = true
		end
		local said: string = string.gsub(result.stdout .. result.stderr, "%d+ of %d+%s*$", "")
		if string.find(said, "%S") then print(said) end
		doneParts += 1
	end)
end
while doneParts < PARTS do
	task.wait(0.05)
end

if hasCrashed then print("FAIL part of the run ended before its last case") end
print(`{passedCount} passed, {wantedCount - passedCount} failed`)
process.exit(if passedCount == wantedCount and not hasCrashed then 0 else 1)
