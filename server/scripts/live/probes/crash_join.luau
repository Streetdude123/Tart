-- Adds a player who fails before the plugin in their DataModel can load.
workspace:SetAttribute("LiveCrashJoiners", true)
game:GetService("StudioTestService"):AddPlayers(1)
return true
