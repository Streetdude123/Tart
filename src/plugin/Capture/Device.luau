--!strict

-- The phone, tablet or console Studio shows the game on. What is chosen in edit is there from a solo test's first line of
-- code, and what is chosen in a solo test stays in edit after it. A multiplayer client has its own.
-- https://create.roblox.com/docs/reference/engine/classes/StudioDeviceSimulatorService

-- `turned` is the name of an Enum.ScreenOrientation, so it can be sent.
export type Chosen = { id: string, turned: string }

-- Asking for every device's kind takes most of a second.
local USUAL: { [string]: string } = {
	desktop = "default",
	phone = "iphone_16",
	tablet = "ipad_10th_generation",
	console = "xbox",
}

local UPRIGHT = "Portrait"

local known: { string } = {}

local Device = {}

local function simulator(): any
	return game:GetService("StudioDeviceSimulatorService" :: any)
end

-- Only phones and tablets turn.
local function turn(way: string): (boolean, any)
	return pcall(simulator().SetOrientationAsync, simulator(), (Enum.ScreenOrientation :: any)[way])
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
	if id ~= "default" and not table.find(known, id) then
		local listed, ids = pcall(function(): { string }
			return simulator():GetDeviceListAsync()
		end)
		if not listed then return nil, `this Studio can't show other devices: {ids}` end
		known = ids
		if not table.find(known, id) then
			return nil, `there is no device "{base}". Use desktop, phone, tablet or console, or one of {table.concat(known, ", ")}`
		end
	end
	local way = held().Name
	if turned > 0 and string.find(way, "^Landscape") then
		return nil, `players can't hold this game upright: StarterGui.ScreenOrientation is {way}`
	end
	return { id = id, turned = if turned > 0 or way == UPRIGHT then UPRIGHT else "LandscapeLeft" }, nil
end

function Device.IsUpright(chosen: Chosen): boolean
	return chosen.turned == UPRIGHT
end

function Device.Now(): Chosen
	return { id = simulator():GetDeviceAsync(), turned = simulator():GetOrientationAsync().Name }
end

-- One after the other, since each keeps how it was last turned.
function Device.Restore(way: { Chosen })
	for _, device in way do
		simulator():SetDeviceAsync(device.id)
		turn(device.turned)
	end
end

-- Returns what shows another device, and says whether it had to change anything, and what goes back to the one from before.
-- `note` gets what `Restore` needs for that, before each change. The view can take a moment longer to get its size.
function Device.Borrow(note: (way: { Chosen }) -> ()): ((chosen: Chosen) -> boolean, () -> boolean)
	local home = Device.Now()
	-- What is shown, as it was before it was turned.
	local had, isTurned = home, false
	local way: { Chosen }? = nil
	local function change(back: { Chosen })
		way = back
		note(back)
	end

	local function use(chosen: Chosen): boolean
		local isOther = chosen.id ~= had.id
		if isOther then
			if isTurned then
				turn(had.turned)
				way = { home }
			end
			if not way then change({ home }) end
			had, isTurned = chosen, false
			simulator():SetDeviceAsync(chosen.id)
			had = Device.Now()
		end
		local mustTurn = Device.IsUpright(chosen) ~= Device.IsUpright(had)
		if mustTurn == isTurned then return isOther end
		change({ had, home })
		local ok, why = turn(if mustTurn then chosen.turned else had.turned)
		if not ok then error(why, 0) end
		isTurned = mustTurn
		return true
	end
	return use, function(): boolean
		if way then Device.Restore(way) end
		return way ~= nil
	end
end

return Device
