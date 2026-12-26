--!strict

local player = game:GetService("Players").LocalPlayer :: Player
local remotes = game:GetService("ReplicatedStorage"):WaitForChild("Remotes")
local page = remotes:WaitForChild("LogPage") :: RemoteFunction
local reopened = remotes:WaitForChild("LogReopened") :: RemoteEvent
local gui = player:WaitForChild("PlayerGui"):WaitForChild("Logbook")
local opener = gui:WaitForChild("Open") :: TextButton
local book = gui:WaitForChild("Book") :: Frame
local body = book:WaitForChild("Body") :: TextLabel
local watchButton = book:WaitForChild("Watch") :: TextButton
local closer = book:WaitForChild("Close") :: TextButton
local tabs = book:WaitForChild("Tabs")

local FIRST = "Tides"
local ON, OFF = Color3.fromRGB(214, 170, 90), Color3.fromRGB(90, 96, 110)

local tab = ""
local isWatched = false
local last: { tab: string, watch: boolean, how: string }? = nil

local function howOf(input: InputObject?): string
	return if input then input.UserInputType.Name else "code"
end

local function turnTo(name: string, how: string)
	tab = name
	for _, button in tabs:GetChildren() do
		if button:IsA("TextButton") then button.BackgroundColor3 = if button.Name == name then ON else OFF end
	end
	body.Text = "..."
	local text = page:InvokeServer(name, how)
	if tab == name then body.Text = text end
end

for _, button in tabs:GetChildren() do
	if not button:IsA("TextButton") then continue end
	button.Activated:Connect(function(input: InputObject?)
		turnTo(button.Name, howOf(input))
	end)
end
watchButton.Activated:Connect(function()
	isWatched = not isWatched
	watchButton.Text = if isWatched then "Night watch: on" else "Night watch: off"
end)
closer.Activated:Connect(function(input: InputObject?)
	last = { tab = tab, watch = isWatched, how = howOf(input) }
	book.Visible = false
	opener.Visible = true
end)
opener.Activated:Connect(function()
	book.Visible = true
	opener.Visible = false
	turnTo(FIRST, "opened")
	if last then reopened:FireServer(last, { tab = tab, watch = isWatched }) end
end)
