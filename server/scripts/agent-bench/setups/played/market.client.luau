--!strict

local ProximityPromptService = game:GetService("ProximityPromptService")

local player = game:GetService("Players").LocalPlayer :: Player
local shown = game:GetService("ReplicatedStorage"):WaitForChild("Remotes"):WaitForChild("PromptsShown") :: RemoteEvent
local arrival = workspace:WaitForChild("Market"):WaitForChild("Arrival") :: BasePart

local SETTLED_SECONDS = 1.5
local names: { [string]: boolean } = {}
local changedAt = os.clock()

local function note(prompt: ProximityPrompt, isShown: boolean?)
	names[prompt.ObjectText] = isShown
	changedAt = os.clock()
end
ProximityPromptService.PromptShown:Connect(function(prompt: ProximityPrompt) note(prompt, true) end)
ProximityPromptService.PromptHidden:Connect(function(prompt: ProximityPrompt) note(prompt, nil) end)

local sentAt = 0
while true do
	task.wait(0.25)
	local root = player.Character and player.Character:FindFirstChild("HumanoidRootPart") :: BasePart?
	if not root or os.clock() - changedAt < SETTLED_SECONDS or sentAt >= changedAt or next(names) == nil then continue end
	if ((root.Position - arrival.Position) * Vector3.new(1, 0, 1)).Magnitude > 3 then continue end
	sentAt = os.clock()
	local list: { string } = {}
	for name in names do
		table.insert(list, name)
	end
	shown:FireServer(list)
end
