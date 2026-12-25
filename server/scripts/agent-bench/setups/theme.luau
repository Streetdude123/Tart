--!strict

-- A style sheet whose tokens are used by its rules, by a script, or by nothing.

local theme: any = Instance.new("StyleSheet")
theme.Name = "Theme"
for index, token in ARGS.tokens do
	theme:SetAttribute(token, Color3.fromHSV(index / #ARGS.tokens, 0.6, 0.8))
end
for index, rule in ARGS.rules do
	local made: any = Instance.new("StyleRule")
	made.Name = rule.selector
	made.Selector = rule.selector
	made.Priority = index
	made.Parent = theme
	for property, value in rule.properties do
		made:SetProperty(property, value)
	end
end
theme.Parent = game:GetService("ReplicatedStorage")

local shared = game:GetService("ReplicatedStorage"):WaitForChild("Shared")
local module = Instance.new("ModuleScript")
module.Name = "RarityColors"
module.Source = ARGS.source
module.Parent = shared
return "ready"
