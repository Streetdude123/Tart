--!strict

-- A counter on the player's screen that takes an order when its button is clicked.

local kiosk = Instance.new("ScreenGui")
kiosk.Name = "Kiosk"
kiosk.ResetOnSpawn = false
local button = Instance.new("TextButton")
button.Name = "Order"
button.AnchorPoint = Vector2.new(0.5, 0.5)
button.Position = UDim2.fromScale(0.5, 0.6)
button.Size = UDim2.fromOffset(180, 56)
button.Text = "Order bait"
button.TextSize = 22
button.Parent = kiosk
local status = Instance.new("TextLabel")
status.Name = "Status"
status.AnchorPoint = Vector2.new(0.5, 0.5)
status.Position = UDim2.new(0.5, 0, 0.6, 60)
status.Size = UDim2.fromOffset(360, 40)
status.Text = "Nothing ordered yet"
status.TextSize = 20
status.Parent = kiosk
kiosk.Parent = game:GetService("StarterGui")

local remote = Instance.new("RemoteEvent")
remote.Name = "PlaceOrder"
remote.Parent = game:GetService("ReplicatedStorage"):WaitForChild("Remotes")

local server = Instance.new("Script")
server.Name = "Kiosk"
server.Source = ARGS.server
server.Parent = game:GetService("ServerScriptService"):WaitForChild("Game")

local client = Instance.new("LocalScript")
client.Name = "KioskButton"
client.Source = ARGS.client
client.Parent = game:GetService("StarterPlayer"):WaitForChild("StarterPlayerScripts")
return "ready"
