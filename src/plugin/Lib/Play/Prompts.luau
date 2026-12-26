--!strict

-- Which ProximityPrompts the player is shown now. The engine only tells as one comes or goes, so the plugin listens from a
-- client's first frame, and code in the game's VM asks it.

local ProximityPromptService = game:GetService("ProximityPromptService")

local Host: any = require(script.Parent.Parent.Parent.Exec.Host)

local shown: { ProximityPrompt } = {}

local Prompts = {}

function Prompts.Listen()
	ProximityPromptService.PromptShown:Connect(function(prompt: ProximityPrompt)
		if not table.find(shown, prompt) then table.insert(shown, prompt) end
	end)
	ProximityPromptService.PromptHidden:Connect(function(prompt: ProximityPrompt)
		local index = table.find(shown, prompt)
		if index then table.remove(shown, index) end
	end)
end

function Prompts.Shown(): { ProximityPrompt }
	return if Host.Ask then Host.Ask("Prompts", "Shown") else table.clone(shown)
end

return Prompts
