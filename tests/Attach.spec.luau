--!strict

local task = require("@lune/task")

local loadPlugin = require("./loadPlugin")
local Attributes = require("./sim/Attributes")

local Spec: { [string]: () -> () } = {}

-- What a DataModel tells its window of itself, once it does.
local function attach(role: "server" | "client" | "both", services: { [string]: any }): { who: string? }
	local said: { who: string? } = {}
	services.RunService = { IsServer = function() return role ~= "client" end, IsClient = function() return role ~= "server" end }
	services.Players = { LocalPlayer = { UserId = -2 } }
	services.HttpService = { GenerateGUID = function() return "made up" end }
	local Attach = loadPlugin("Playtest/Attach", {
		modules = {
			Bridge = { Join = function(as: any) said.who = table.concat({ as.transport() }, " ") end },
			Links = { supported = true, CanReach = function() return true end },
			Link = { For = function(whoIs: any) return whoIs end },
			Errors = {},
		},
		globals = { game = { GetService = function(_: any, name: string) return services[name] end } },
	})
	task.spawn(Attach.Start)
	return said
end

Spec["a playtest's DataModels all give it the name its server has: Tart's, or one made up, and never one saved in the place"] = function()
	for _, case in { { args = { tart = "by Tart" }, name = "by Tart" }, { args = nil, name = "made up" }, { args = "a person's", name = "made up" } } do
		local marks = Attributes({ TartTest = "saved in the place" })
		local tests = { GetTestArgs = function() return case.args end }
		local own = Attributes({})
		assert(attach("server", { TestService = marks, CoreGui = own, StudioTestService = tests }).who == case.name)
		assert(attach("client", { TestService = marks, CoreGui = Attributes({}) }).who == `{case.name} 0 2`)
		assert(attach("both", { TestService = marks, CoreGui = Attributes({}), StudioTestService = tests }).who == `{case.name} 0 2`)
		own:SetAttribute("TartTest", "from before the reload")
		assert(attach("server", { TestService = marks, CoreGui = own }).who == "from before the reload")
	end
end

Spec["a client whose server hasn't named the playtest yet waits for it"] = function()
	local marks = Attributes({})
	local client = attach("client", { TestService = marks, CoreGui = Attributes({}) })
	marks:SetAttribute("Another", true)
	task.wait()
	assert(not client.who, "it attached to no playtest")
	marks:SetAttribute("TartTest", "late")
	task.wait()
	assert(client.who == "late 0 2", client.who or "it never attached")
end

return Spec
