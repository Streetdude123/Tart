-- Keeps the text of every script in the edit place, or with ARGS.compare says which are no longer what was kept.
local now: { [Instance]: string } = {}
local count = 0
for _, script in gizmo.Find(nil, "LuaSourceContainer") do
	local readable, source = pcall(function(): any
		return (script :: any).Source
	end)
	if readable then
		now[script] = source
		count += 1
	end
end
local before: { [Instance]: string } = gizmo.state.liveSources or {}
if not ARGS.compare then
	gizmo.state.liveSources = now
	return { count = count }
end
local changed = {}
for script, source in before do
	if now[script] ~= source then table.insert(changed, `{script:GetFullName()} {if now[script] then "changed" else "is gone"}`) end
end
for script in now do
	if not before[script] then table.insert(changed, `{script:GetFullName()} is new`) end
end
return { count = count, changed = changed, tagged = #game:GetService("CollectionService"):GetTagged("GizmoReplaced") }
