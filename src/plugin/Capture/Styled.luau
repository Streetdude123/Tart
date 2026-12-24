--!strict

-- Waits until what StyleSheets give an element can be read: Studio applies every pending change once per drawn frame.
-- A tool that reads styled values sets `Tool.Before = Styled.Await`.

local RunService = game:GetService("RunService")

local Drawn = require(script.Parent.Drawn)

-- Seven frames of a window in the background, which draws 15 a second.
local GIVE_UP_AFTER = 0.5
local STALE = "Studio isn't drawing (display off, or a playtest has the view), so styles changed since it stopped may be missing here."

local Styled = {}

-- Nil once they are there, or else the line the answer needs.
function Styled.Await(): string?
	-- A test server never draws.
	if RunService:IsRunning() and not RunService:IsClient() then return nil end
	return if Drawn.Frames(1, GIVE_UP_AFTER) then nil else STALE
end

return Styled
