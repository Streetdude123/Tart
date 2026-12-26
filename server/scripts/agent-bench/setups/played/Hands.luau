--!strict

-- What a character carries is welded in front of it.

local Hands = {}

function Hands.take(character: Model, part: BasePart)
	local root = character:WaitForChild("HumanoidRootPart") :: BasePart
	part.Anchored = false
	part.CanCollide = false
	part.Massless = true
	part.CFrame = root.CFrame * CFrame.new(0, 0.5, -2.5)
	local weld = Instance.new("WeldConstraint")
	weld.Name = "Grip"
	weld.Part0 = root
	weld.Part1 = part
	weld.Parent = part
end

function Hands.put(part: BasePart, at: CFrame)
	local weld = part:FindFirstChild("Grip")
	if weld then weld:Destroy() end
	part.Anchored = true
	part.CFrame = at
end

return Hands
