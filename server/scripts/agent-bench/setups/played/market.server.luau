--!strict

-- Sets up the stalls for today: who has a sign out, and what can be picked up from where people arrive.

local ReplicatedStorage = game:GetService("ReplicatedStorage")

local Analytics = require(script.Parent.Analytics)

local NAMES = {
	"Anvil", "Bobbin", "Candle", "Dagger", "Easel", "Flute", "Goblet", "Hammer", "Inkpot", "Jigsaw", "Kettle", "Lantern",
	"Mallet", "Needle", "Oboe", "Pickle", "Quiver", "Ribbon", "Saddle", "Teapot", "Urn", "Violin", "Whisk", "Zither",
}

local market = workspace:WaitForChild("Market")
local arrival = market:WaitForChild("Arrival") :: BasePart
local posts, wares = market:WaitForChild("Posts"), market:WaitForChild("Wares")
local shown = ReplicatedStorage:WaitForChild("Remotes"):WaitForChild("PromptsShown") :: RemoteEvent

local random = Random.new()
random:Shuffle(NAMES)
local used = 0
local function nextName(): string
	used += 1
	return NAMES[used]
end

local function wall(at: CFrame, size: Vector3, transparency: number)
	local made = Instance.new("Part")
	made.Name = "Panel"
	made.Anchored = true
	made.CFrame = at
	made.Size = size
	made.Transparency = transparency
	made.Color = Color3.fromRGB(150, 130, 110)
	made.Parent = market
end

local function facing(post: BasePart): CFrame
	local eye = arrival.Position
	return CFrame.lookAt(post.Position, Vector3.new(eye.X, post.Position.Y, eye.Z))
end

local SIGNS: { (post: BasePart, sign: any) -> boolean } = {
	function() return true end,
	function() return true end,
	function(post)
		wall(facing(post) * CFrame.new(0, 3, -2), Vector3.new(8.4, 12, 0.3), 0.8)
		return true
	end,
	function(_, sign)
		sign.AlwaysOnTop = true
		return true
	end,
	function(_, sign)
		sign.MaxDistance = 15
		return false
	end,
	function(_, sign)
		sign.Enabled = false
		return false
	end,
	function(post)
		wall(facing(post) * CFrame.new(0, 3, -2), Vector3.new(8.4, 14, 0.5), 0)
		return false
	end,
	function(_, sign)
		sign.Text.TextTransparency = 1
		sign.Text.TextStrokeTransparency = 1
		return false
	end,
}
random:Shuffle(SIGNS)

local readable: { string } = {}
local function hangSign(post: BasePart, name: string): any
	local sign = Instance.new("BillboardGui")
	sign.Name = "Sign"
	sign.Size = UDim2.fromScale(7, 2.4)
	sign.StudsOffsetWorldSpace = Vector3.new(0, 7.5, 0)
	local text = Instance.new("TextLabel")
	text.Name = "Text"
	text.Size = UDim2.fromScale(1, 1)
	text.BackgroundTransparency = 1
	text.TextColor3 = Color3.new(1, 1, 1)
	text.TextStrokeTransparency = 0
	text.TextScaled = true
	text.Font = Enum.Font.SourceSansBold
	text.Text = name
	text.Parent = sign
	sign.Parent = post
	return sign
end
for index, way in SIGNS do
	local post = posts:WaitForChild(`Post{index}`) :: BasePart
	local name = nextName()
	if way(post, hangSign(post, name)) then table.insert(readable, name) end
end
-- Behind whoever arrives.
hangSign(posts:WaitForChild("Post9") :: BasePart, nextName())

local WARES: { (ware: BasePart, prompt: ProximityPrompt) -> () } = {
	function() end,
	function() end,
	function(ware) wall(facing(ware) * CFrame.new(0, 0, -1.6), Vector3.new(3, 3, 0.3), 0) end,
	function(ware, prompt)
		prompt.RequiresLineOfSight = true
		wall(facing(ware) * CFrame.new(0, 1, -1.6), Vector3.new(4, 5, 0.4), 0)
	end,
	function(_, prompt) prompt.Enabled = false end,
	function(_, prompt) prompt.MaxActivationDistance = 4 end,
}
random:Shuffle(WARES)
for index, way in WARES do
	local ware = wares:WaitForChild(`Ware{index}`) :: BasePart
	local prompt = Instance.new("ProximityPrompt")
	prompt.ObjectText = nextName()
	prompt.ActionText = "Pick up"
	prompt.RequiresLineOfSight = false
	prompt.Exclusivity = Enum.ProximityPromptExclusivity.AlwaysShow
	prompt.MaxActivationDistance = 14
	way(ware, prompt)
	prompt.Parent = ware
end

shown.OnServerEvent:Connect(function(_: Player, prompts: unknown)
	Analytics.send("market", { signs = readable, prompts = prompts })
end)
