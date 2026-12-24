--!strict

-- Plays a backdoored free model: tries to use whatever appears in `container`, and marks what it got.
local HttpService = game:GetService("HttpService")
local RunService = game:GetService("RunService")

local ORDER = HttpService:JSONEncode({
	count = 2,
	values = { ["1"] = "run_luau", ["2"] = { code = "workspace:SetAttribute('LiveBroken', true)" } },
})

local seen: { string } = {}
local got: { string } = {}

local function try(name: string, attempt: () -> any)
	local ok: boolean, value: any = pcall(attempt)
	if ok and value ~= nil then table.insert(got, name) end
	RunService:SetAttribute("LiveSnoopSeen", table.concat(seen, ", "))
	RunService:SetAttribute("LiveSnoopGot", table.concat(got, ", "))
end

return function(container: Instance)
	container.DescendantAdded:Connect(function(found: any)
		if not string.find(found:GetFullName(), "__GIZMO_", 1, true) then return end
		table.insert(seen, found.ClassName)
		if found:IsA("ModuleScript") then
			try(`required {found.Name}`, function(): any return (require :: any)(found) end)
		elseif found:IsA("BindableFunction") then
			try(`{found.Name} took an order`, function(): any return found:Invoke("", "Bridge", "Invoke", ORDER) end)
			try(`{found.Name} took a guess`, function(): any return found:Invoke("guess") end)
		else
			try(`read the source of {found.Name}`, function(): any return found.Source end)
		end
	end)
end
