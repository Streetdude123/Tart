-- ARGS.own: the names STUDIO_OWN lists. ARGS.ours: the services the fixture puts something in, or that always hold something.
local invalid, missing, absent = {}, {}, 0
for _, name in ARGS.own do
	local known, found = pcall(game.FindService, game, name)
	if not known then
		table.insert(invalid, name)
	elseif not found then
		absent += 1
	end
end
local children = game:GetChildren()
for _, service in children do
	local readable, className, held = pcall(function(): (string, number)
		return service.ClassName, #service:GetChildren()
	end)
	if readable and held > 0 and not table.find(ARGS.own, className) and not table.find(ARGS.ours, className) then
		table.insert(missing, `{className} ({held})`)
	end
end
return { children = #children, invalid = invalid, missing = missing, absent = absent }
