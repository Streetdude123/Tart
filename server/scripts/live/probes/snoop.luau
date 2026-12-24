local RunService = game:GetService("RunService")
local reached, why = gizmo.Tool("run_luau", { code = "return 1", context = "plugin" })
return {
	seen = RunService:GetAttribute("LiveSnoopSeen") or "",
	got = RunService:GetAttribute("LiveSnoopGot") or "",
	above = if getfenv(gizmo.Make).script.Parent then "a module's parent" else "",
	edit = if reached then "ran code in the edit session" else "",
	why = why,
}
