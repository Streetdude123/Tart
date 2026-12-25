--!strict

-- Studio's simulated network and device, as measured in 0.751: one of each for a process, which a solo test shares with
-- edit and every client of a multiplayer test has for itself. The network is saved, and the device forgotten. A device
-- keeps how it was last turned.

local Conditions = {}

local DEVICES = { "xbox", "iphone_16", "ipad_10th_generation" }

export type Process = { InboundNetworkMinDelayMs: number, OutboundNetworkMinDelayMs: number, device: string, turned: { [string]: string } }

function Conditions.Process(): Process
	return { InboundNetworkMinDelayMs = 0, OutboundNetworkMinDelayMs = 0, device = "default", turned = {} }
end

function Conditions.Simulator(process: Process): any
	return {
		GetDeviceListAsync = function(): { string } return DEVICES end,
		GetDeviceAsync = function(): string return process.device end,
		GetOrientationAsync = function(): any return process.turned[process.device] or "LandscapeLeft" end,
		SetDeviceAsync = function(_: any, id: string)
			assert(id == "default" or table.find(DEVICES, id), `device not found: {id}`)
			process.device = id
		end,
		SetOrientationAsync = function(_: any, orientation: any)
			assert(process.device ~= "default" and process.device ~= "xbox", "orientation can only be set on mobile (phone or tablet) devices")
			process.turned[process.device] = orientation
		end,
	}
end

function Conditions.Settings(process: Process): () -> any
	return function(): any
		return { GetService = function(_: any, name: string): any
			assert(name == "NetworkSettings", name)
			return process
		end }
	end
end

return Conditions
