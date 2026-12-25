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
	return { id = id, orientation = if turned > 0 then Enum.ScreenOrientation.Portrait else Enum.ScreenOrientation.LandscapeLeft }, nil
end

function Device.Now(): Chosen
	return { id = simulator():GetDeviceAsync(), orientation = simulator():GetOrientationAsync() }
end

-- Returns once the view has the device's size.
function Device.Use(chosen: Chosen)
	simulator():SetDeviceAsync(chosen.id)
	if chosen.id ~= "default" then simulator():SetOrientationAsync(chosen.orientation) end
end

return Device
