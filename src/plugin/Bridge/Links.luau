--!strict

-- Studio's own links between this plugin in the edit window and in the playtests that window spawned.
-- https://create.roblox.com/docs/reference/engine/classes/PluginConnectionService

export type Link = {
	Connected: boolean,
	TargetId: string,
	BindToMessage: (self: Link, callback: (message: any) -> ()) -> { Disconnect: (self: any) -> () },
	SendMessage: (self: Link, message: string) -> (),
	GetPropertyChangedSignal: (self: Link, property: string) -> RBXScriptSignal,
}

local ok: boolean, service: any = pcall(function(): any
	return (game :: any):GetService("PluginConnectionService")
end)

local Links = {}

-- False only in a Studio from before the service.
Links.supported = ok and service ~= nil
Links.OLD_STUDIO = "this Studio is too old for Gizmo to reach its playtests; update Studio"

local function kindOf(name: "Edit" | "Test"): any
	return (Enum :: any).PluginConnectionTargetType[name]
end

function Links.CanReach(name: "Edit" | "Test"): boolean
	return Links.supported and service:CanHaveConnectionType(kindOf(name))
end

-- Calls `found` with every link there is or will be. What it returns is called once that link is lost.
function Links.Each(name: "Edit" | "Test", found: (link: Link) -> () -> ())
	local kind: any = kindOf(name)
	local known: { [string]: boolean } = {}

	local function take(link: any)
		local id: string = link.TargetId
		if link.Type ~= kind or known[id] or not link.Connected then return end
		known[id] = true
		local lost: () -> () = found(link)
		local function check()
			if link.Connected or not known[id] then return end
			known[id] = nil :: any
			lost()
		end
		link:GetPropertyChangedSignal("Connected"):Connect(check)
		check()
	end

	-- In this order, so a link made in between is seen; one seen twice is taken once.
	service.Connected:Connect(take)
	for _, link in service:GetPluginConnectionsOfType(kind) do
		take(link)
	end
end

return Links
