--!strict

-- What only the plugin may do. The running game gets HostInGame.luau in this module's place, which
-- asks this one, so everything built on it works the same in both VMs.

local CoreGui = game:GetService("CoreGui")

local Source = require(script.Parent.Source)

local FOLDER_NAME = "GIZMO_Exec"

local Host = {}

local scratch: Folder? = nil

-- Where compiled chunks go. CoreGui isn't saved, so a crash mid-run leaves nothing behind to commit
-- and nothing for Rojo to fight with.
function Host.Scratch(): Instance?
	local existing = scratch
	if existing and existing.Parent then
		return existing
	end

	-- First call of the session also sweeps: anything already here is an orphan from a plugin
	-- reload or a Studio crash, and nothing in it was worth keeping.
	local stale = CoreGui:FindFirstChild(FOLDER_NAME)
	if stale then
		stale:Destroy()
	end

	local created = Instance.new("Folder")
	created.Name = FOLDER_NAME
	created.Parent = CoreGui
	scratch = created
	return created
end

function Host.NewScript(className: string, source: string): Instance
	local created: any = Instance.new(className)
	Source.Write(created, source)
	return created
end

function Host.UserId(): number?
	local ok, userId = pcall(function()
		return game:GetService("StudioService"):GetUserId()
	end)
	return if ok then userId else nil
end

-- What to add to an error the engine raised about permissions. Nothing is out of reach here.
function Host.Explain(problem: string): string
	return problem
end

return Host
