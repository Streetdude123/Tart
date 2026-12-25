-- Two React stories, one of which raises, or what the one that draws has left behind.
local ServerStorage = game:GetService("ServerStorage")
local home = ServerStorage:FindFirstChild("LiveStories")
if ARGS.ask == "left" then
	local answer = {
		effect = home:GetAttribute("Effect"),
		mount = game:GetService("StarterGui"):FindFirstChild("TartStory") ~= nil,
	}
	home:Destroy()
	return answer
end

if home then home:Destroy() end
if not ServerStorage:FindFirstChild("React") then return false end
home = Instance.new("Folder")
home.Name = "LiveStories"
home.Parent = ServerStorage
for name, body in {
	Draws = [[
		local fill = React.useState(props.controls.Look.Fill)
		React.useEffect(function()
			home:SetAttribute("Effect", "running")
			return function() home:SetAttribute("Effect", "cleaned up") end
		end, {})
		return React.createElement("Frame", { Size = UDim2.fromScale(1, 1), BackgroundColor3 = fill, BorderSizePixel = 0 })
	]],
	Raises = [[error("no theme for " .. tostring(props.controls.Look.Fill))]],
} do
	local component = Instance.new("Folder")
	component.Name = name
	component.Parent = home
	local story = Instance.new("ModuleScript")
	story.Name = `{name}.story`
	story.Source = `local home = script.Parent.Parent\nlocal React = require(home.Parent.React.React)\n`
		.. `return \{ react = React, reactRoblox = require(home.Parent.React.ReactRoblox), controls = \{ Look = \{ EntryType = "ControlGroup", Controls = \{ Fill = Color3.new(0, 1, 0) } } }, story = function(props)\n{body}\nend }`
	story.Parent = component
end
return true
