--!strict

local CameraHold = require("../src/plugin/Capture/CameraHold")

local Spec: { [string]: () -> () } = {}

local function expect(label: string, actual: any, wanted: any): ()
	assert(actual == wanted, `{label}: expected {wanted}, got {actual}`)
end

local function heldCamera(): (any, any)
	local camera: any = { CFrame = "game 1", FieldOfView = 70 }
	return camera, CameraHold.new(camera, { "FieldOfView", "CFrame" })
end

function Spec.TheGameNeverSeesThePoseWhenItRuns()
	local camera, hold = heldCamera()
	hold.Aim({ CFrame = "pose", FieldOfView = 40 })
	expect("posed at once", camera.CFrame, "pose")
	for step = 2, 4 do
		hold.Lend()
		expect("lent back", camera.CFrame, `game {step - 1}`)
		camera.CFrame = `game {step}`
		hold.Take()
		expect("posed for the render", `{camera.CFrame} {camera.FieldOfView}`, "pose 40")
	end
	hold.Release()
	expect("restored to the latest", `{camera.CFrame} {camera.FieldOfView}`, "game 4 70")
	hold.Take()
	expect("nothing left to take", camera.CFrame, "game 4")
end

function Spec.ALateWriteLosesTheFrameButIsKept()
	local camera, hold = heldCamera()
	hold.Aim({ CFrame = "pose" })
	camera.CFrame = "game 2"
	hold.Changed("CFrame")
	expect("pose wins", camera.CFrame, "pose")
	hold.Release()
	expect("write kept", camera.CFrame, "game 2")

	hold.Aim({ CFrame = "pose" })
	camera.CFrame = "game 3"
	hold.Release()
	expect("unannounced write kept", camera.CFrame, "game 3")
end

function Spec.AnEngineThatRoundsWhatItStoresDoesNotLoop()
	local stored: { [string]: any } = { FieldOfView = 70 }
	local writes = 0
	local hold: any
	local camera: any = setmetatable({}, {
		__index = stored,
		__newindex = function(_, property, value)
			writes += 1
			assert(writes < 20, "writing forever")
			stored[property] = math.round(value)
			hold.Changed(property)
		end,
	})
	hold = CameraHold.new(camera, { "FieldOfView" })
	hold.Aim({ FieldOfView = 33.3 })
	hold.Changed("FieldOfView")
	expect("clamped pose", camera.FieldOfView, 33)
	hold.Release()
	expect("restored", camera.FieldOfView, 70)
end

function Spec.WhatTheEngineSetsMeanwhileIsNotKept()
	local camera: any = { CameraType = "Fixed", Focus = "focus 1", CFrame = "view 1" }
	local hold = CameraHold.new(camera, { "CameraType", "Focus", "CFrame" }, function(property, value, pose)
		return property == "Focus" and value == `ahead of {pose.CFrame}`
	end)
	for shot = 1, 2 do
		hold.Aim({ CameraType = "Scriptable", Focus = `target {shot}`, CFrame = `pose {shot}` })
		camera.Focus = `ahead of pose {shot}`
		hold.Changed("Focus")
		expect("the engine's", camera.Focus, `ahead of pose {shot}`)
		hold.Lend()
		expect("lent back", `{camera.CameraType}, {camera.Focus}, {camera.CFrame}`, "Fixed, focus 1, view 1")
		hold.Take()
	end
	for index, property in { "CFrame", "Focus" } do
		camera[property] = `another plugin's {index}`
		hold.Changed(property)
		camera.Focus = "ahead of pose 2"
		hold.Changed("Focus")
	end
	hold.Release()
	expect("another plugin's", `{camera.CFrame}, {camera.Focus}`, "another plugin's 1, another plugin's 2")
end

function Spec.AimingAgainKeepsTheGamesValues()
	local camera, hold = heldCamera()
	hold.Aim({ CFrame = "pose 1", FieldOfView = 40 })
	hold.Aim({ CFrame = "pose 2" })
	expect("second pose, own field of view", `{camera.CFrame} {camera.FieldOfView}`, "pose 2 70")
	hold.Release()
	expect("restored", camera.CFrame, "game 1")
end

return Spec
