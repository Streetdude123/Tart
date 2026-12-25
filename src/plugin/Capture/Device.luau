--!strict

-- The phone, tablet or console Studio shows the game on. What is chosen in edit is there from a solo test's first line of
-- code, and what is chosen in a solo test stays in edit after it. A multiplayer client has its own.
-- https://create.roblox.com/docs/reference/engine/classes/StudioDeviceSimulatorService

export type Chosen = { id: string, orientation: any }

-- Asking for every device's kind takes most of a second.
local USUAL: { [string]: string } = {
	desktop = "default",
	phone = "iphone_16",
	tablet = "ipad_10th_generation",
	console = "xbox",
}

local Device = {}

local function simulator(): any
	return game:GetService("StudioDeviceSimulatorService" :: any)
end

-- Only phones and tablets turn.
local function turn(orientation: any): (boolean, any)
	return pcall(simulator().SetOrientationAsync, simulator(), orientation)
end

-- How the game has its players hold a phone.
local function held(): any
	local player = game:GetService("Players").LocalPlayer
	local own: any = player and player:FindFirstChildOfClass("PlayerGui")
	return (own or game:GetService("StarterGui") :: any).ScreenOrientation
end

-- "phone", "tablet portrait", or a device's own id. Returns why not when there is none like it.
function Device.Named(name: string): (Chosen?, string?)
	local base, turned = string.gsub(name, " portrait$", "")
	local id = USUAL[base] or base
	local listed, ids = pcall(function(): { string }
		return simulator():GetDeviceListAsync()
	end)
	if not listed then return nil, `this Studio can't show other devices: {ids}` end
	if id ~= "default" and not table.find(ids, id) then
		return nil, `there is no device "{base}". Use desktop, phone, tablet or console, or one of {table.concat(ids, ", ")}`
	end
	local way = held()
	if turned > 0 and string.find(way.Name, "^Landscape") then
		return nil, `players can't hold this game upright: StarterGui.ScreenOrientation is {way.Name}`
	end
	local isUpright = turned > 0 or way == Enum.ScreenOrientation.Portrait
	return { id = id, orientation = if isUpright then Enum.ScreenOrientation.Portrait else Enum.ScreenOrientation.LandscapeLeft }, nil
end

-- What puts back the device that is chosen now, and which that is.
function Device.Keep(): (() -> (), Chosen)
	local service = simulator()
	local id, orientation = service:GetDeviceAsync(), service:GetOrientationAsync()
	return function()
		service:SetDeviceAsync(id)
		turn(orientation)
	end, { id = id, orientation = orientation }
end

-- Returns what undoes it. The view can take a moment longer to get its size. Every device keeps how it was last turned.
function Device.Use(chosen: Chosen): () -> ()
	local service = simulator()
	local putBack = Device.Keep()
	service:SetDeviceAsync(chosen.id)
	local had = service:GetOrientationAsync()
	local function undo()
		turn(had)
		putBack()
	end
	local isTurned, why = turn(chosen.orientation)
	if not isTurned and chosen.orientation == Enum.ScreenOrientation.Portrait then
		undo()
		error(why, 0)
	end
	return undo
end

return Device
